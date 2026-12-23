"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Checkbox } from "@/components/contour/Checkbox";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Field } from "@/components/contour/Field";
import { Island } from "@/components/contour/Island";
import { Mono } from "@/components/contour/Mono";
import { Note } from "@/components/contour/Note";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import { TextLink } from "@/components/contour/TextLink";
import { useToast } from "@/components/contour/Toast";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { PRODUCT_NAME } from "@/lib/brand";
import { useHere } from "@/lib/useHere";

import { ConditionEditor } from "../forms/ConditionEditor";
import type { RuleNaming } from "../forms/ConditionRuleEditor";
import { DateTimeSettings } from "../forms/DateTimeSettings";
import { DynamicOptionsEditor } from "../forms/DynamicOptionsEditor";
import { FORMAT_LABEL } from "../forms/model";
import { NumberBoundsEditor } from "../forms/NumberBoundsEditor";
import { formatPatch, type QuestionPatch, saveProblem } from "../forms/QuestionSettings";
import type { QuestionKind, RawQuestion } from "../forms/raw";
import { TextSourceSettings } from "../forms/TextSourceSettings";
import { useLeaveGuard } from "../shell/useLeaveGuard";
import {
	asRuleQuestions,
	type DraftProblems,
	draftProblems,
	hasChanges,
	leaveQuestion,
	LIMITS,
	ruleCandidates,
	type SaveRefusal,
	takenCodes,
	type VariableDraft
} from "./authoring";
import { type LibraryVariable, SECTIONS, type TemplateLink } from "./schema";
import { FORMS_KEEP_COPY, STALE_COPY } from "./variable";

const KINDS: readonly QuestionKind[] = ["one", "many", "text", "number", "dateTime"];
const NOTHING = "Nothing was saved.";
/** A new variable saved while the person kept typing: what they typed since is still on screen, not yet saved. */
const TYPED_SINCE = "What you changed while it saved is still here. Save changes to keep it.";

/** How a variable's display rule names other variables: by code and wording, never by identity. */
const LIBRARY_NAMING: RuleNaming = {
	target: "Variable",
	describe: question => question.label,
	missing: () => "A variable this library does not list — choose another",
	none: "A display rule can name variables on this level or a higher one. There are none yet."
};

/** What a save answered: the variable as saved, or why not. Edits stay on screen unless it saved. */
export type VariableSaveOutcome =
	| { readonly status: "saved"; readonly variable: LibraryVariable }
	| { readonly status: "refused"; readonly refusal: SaveRefusal }
	/**
	 * It changed since the page read it (412, 428): nothing is merged. `unsure`: the save's answer was lost and it
	 * may have landed before that change. `inspect`: the variable's page, where this one cannot show the latest.
	 */
	| { readonly status: "stale"; readonly unsure?: boolean; readonly inspect?: PageLink }
	| { readonly status: "failed"; readonly message: string }
	/**
	 * The save's answer was lost and it may have landed. `inspect`: a variable the manager should open and check.
	 * `check`: reads the library again for what became of it; the save itself is not sent again.
	 */
	| {
			readonly status: "unconfirmed";
			readonly message: string;
			readonly inspect?: PageLink;
			readonly check?: () => Promise<VariableSaveOutcome>;
	  };

type PageLink = { readonly href: string; readonly label: string };

type NotSaved = Exclude<VariableSaveOutcome, { status: "saved" }>;

/** A save whose answer was lost: what it sent, not what is on screen once more is typed, and what is known of it. */
type LostSave = { readonly sent: VariableDraft; readonly known: NotSaved };

/** What the library answered about the save of `sent`, and whether that settles one whose answer was lost before. */
type Answer = { readonly outcome: VariableSaveOutcome; readonly sent: VariableDraft; readonly settles: boolean };

export type VariableEditorProps = {
	mode: "new" | "edit";
	/** The variable as the library holds it, or a new one's starting point. */
	initial: VariableDraft;
	/** "Project", "Site · Fall Creek": the level, fixed once chosen. */
	levelText: string;
	/** The scope's whole library: the groups to pick from, the codes taken, the variables a rule may name. */
	variables: readonly LibraryVariable[];
	/** Templates that list this variable and will use the new version (L13). */
	templates?: readonly TemplateLink[];
	/** A named template's page in this library, so the edit note and a refusal link to it. */
	templateHref?: (templateId: string) => string;
	timeZone?: string;
	/** Sends the whole variable. Called only when the checks before sending pass. */
	save: (draft: VariableDraft) => Promise<VariableSaveOutcome>;
	/** Reads the page again, for a stale save. The edits on screen are given up only if the person chooses. */
	onReload: () => void;
	onSaved?: (variable: LibraryVariable) => void;
	/**
	 * Where to go once saved, if anywhere: New variable opens the saved variable's page. The leave guard is released
	 * first, so the page it took over in history is not stepped back to.
	 */
	leaveTo?: (variable: LibraryVariable) => string | null;
};

/** Sets or clears question fields, as the form editor does: `undefined` removes an optional key. */
function patched(question: RawQuestion, patch: QuestionPatch): RawQuestion {
	const next: Record<string, unknown> = { ...question };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) delete next[key];
		else next[key] = value;
	}
	return next as RawQuestion;
}

/**
 * A new or saved variable's settings (LIBRARY-UI.md 4.3): the form editor's own pieces for wording, answer
 * format, options, bounds, date and time, data column and display rule, with the code, group, form section and
 * level. Saving is explicit, with Save and Discard and the leave-page dialog the editors use. A stale save is
 * refused and the edits stay on screen; nothing is merged. A display rule can name only variables on the same
 * level or a higher one. An answer that arrives late loses nothing typed since it was asked for, and takes nobody
 * back to a page they have left.
 */
export function VariableEditor({
	mode,
	initial,
	levelText,
	variables,
	templates = [],
	templateHref,
	timeZone = "UTC",
	save,
	onReload,
	onSaved,
	leaveTo
}: VariableEditorProps) {
	const id = useId();
	const toast = useToast();
	const [baseline, setBaseline] = useState(initial);
	const [draft, setDraft] = useState(initial);
	const [problems, setProblems] = useState<DraftProblems>({});
	const [result, setResult] = useState<NotSaved | null>(null);
	// Its own state and no transition: React holds every navigation until a transition's request is answered.
	const [busy, setBusy] = useState<"saving" | "checking" | null>(null);
	// Until a check, or a later save that goes through, settles whether it landed.
	const [lost, setLost] = useState<LostSave | null>(null);
	const note = busy === "saving" ? null : (result ?? lost?.known ?? null);
	// A new variable, once saved, is edited as the saved variable it now is: its code is fixed.
	const [created, setCreated] = useState(false);
	const isNew = mode === "new" && !created;
	const firstProblem = useRef<HTMLDivElement>(null);
	const saveButton = useRef<HTMLButtonElement>(null);
	const dirty = hasChanges(baseline, draft);
	const guard = useLeaveGuard(dirty);
	const leaving = leaveQuestion({ isNew, saving: busy !== null, unsure: lost !== null });
	const here = useHere();
	// The page as it stands now, for a save that answers after the person typed more or asked to leave.
	const latest = useRef({ draft, guard });
	useEffect(() => {
		latest.current = { draft, guard };
	});

	const byId = useMemo(() => new Map(variables.map(variable => [variable.id, variable])), [variables]);
	const candidates = useMemo(
		() =>
			asRuleQuestions(
				ruleCandidates({ id: draft.question.id, level: draft.level, site_id: draft.siteId }, variables, byId)
			),
		[draft.question.id, draft.level, draft.siteId, variables, byId]
	);
	const groups = useMemo(() => [...new Set(variables.map(variable => variable.group))].sort(), [variables]);
	const question = draft.question;

	function change(patch: QuestionPatch) {
		setDraft(current => ({ ...current, question: patched(current.question, patch) }));
	}

	function submit() {
		const found = draftProblems(draft, {
			isNew,
			taken: takenCodes(variables, draft),
			byId,
			problemOf: candidate => (candidate.label.trim() === "" ? null : saveProblem(candidate))
		});
		setProblems(found);
		setResult(null);
		if (Object.keys(found).length > 0) {
			requestAnimationFrame(() =>
				firstProblem.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus()
			);
			return;
		}
		void ask("saving", async () => {
			const outcome = await save(draft);
			// Changed or taken since, perhaps by the save whose answer was lost: what became of that one is said instead.
			const since =
				outcome.status === "stale" ||
				(outcome.status === "refused" && outcome.refusal.fields.code !== undefined);
			if (since && lost && lost.sent.code.trim() === draft.code.trim()) return recheck(lost);
			return { outcome, sent: draft, settles: outcome.status === "saved" };
		});
	}

	/** Asks again what became of a save whose answer was lost, where asking can tell. */
	async function recheck({ sent, known }: LostSave): Promise<Answer> {
		const check = known.status === "unconfirmed" ? known.check : undefined;
		return { outcome: check ? await check() : known, sent, settles: true };
	}

	/** Sends a save, or asks what became of one, and shows what the library answered. */
	async function ask(what: "saving" | "checking", request: () => Promise<Answer>) {
		setBusy(what);
		try {
			const { outcome, sent, settles } = await request();
			if (outcome.status === "unconfirmed" || (outcome.status === "stale" && outcome.unsure)) {
				setResult(null);
				return setLost({ sent, known: outcome });
			}
			if (settles) setLost(null);
			if (outcome.status === "saved") return adopt(outcome.variable, sent);
			if (outcome.status === "refused") setProblems(outcome.refusal.fields);
			setResult(outcome);
		} catch (error) {
			// The call itself was lost or refused before it ran: the wording stays, and the message says which.
			const cause = causeOf(error);
			const message = rejectionCopy(cause, "kept", NOTHING);
			if (cause === "unknown") setLost({ sent: draft, known: { status: "unconfirmed", message } });
			else setResult({ status: "failed", message });
		} finally {
			setBusy(null);
		}
	}

	/** The library holds `sent`, as this variable: anything typed since stays, and shows as unsaved. */
	function adopt(variable: LibraryVariable, sent: VariableDraft) {
		// The code is fixed once saved, so it is the library's, whatever was typed into it meanwhile.
		const { id, code } = variable;
		const typedSince = hasChanges(sent, latest.current.draft);
		setBaseline({ ...sent, code, question: { ...sent.question, id } });
		setDraft(current => ({ ...current, code, question: { ...current.question, id } }));
		setCreated(true);
		setResult(null);
		toast({
			title: `${code} is saved`,
			description: leaveTo && typedSince && here.current ? TYPED_SINCE : FORMS_KEEP_COPY,
			tone: "saved"
		});
		if (!here.current) return;
		onSaved?.(variable);
		// Leaving would lose what was typed while the save ran: stay, with those changes still unsaved.
		if (typedSince) return;
		// Someone already asked to go elsewhere, and nothing is unsaved now: go there, not to the new page.
		if (latest.current.guard.leavingTo !== null) return latest.current.guard.leave();
		const href = leaveTo?.(variable);
		if (href) latest.current.guard.go(href);
	}

	return (
		<Island title={mode === "new" ? "New variable" : "Settings"} divided={false}>
			<div ref={firstProblem} className="flex min-w-0 flex-col gap-6">
				<div className="grid gap-5 sm:grid-cols-2">
					{isNew ? (
						<Field
							label="Code"
							htmlFor={`${id}-code`}
							hint="Unique in this library, such as Age1. It cannot change after the first save."
							error={problems.code}>
							<TextInput
								value={draft.code}
								maxLength={LIMITS.code}
								spellCheck={false}
								autoComplete="off"
								onChange={event => setDraft(current => ({ ...current, code: event.target.value }))}
							/>
						</Field>
					) : (
						<div className="flex flex-col gap-1">
							<p className="type-mono-label text-ink-2">Code</p>
							<Mono className="wrap-anywhere text-ink">{draft.code}</Mono>
						</div>
					)}
					<div className="flex flex-col gap-1">
						<p className="type-mono-label text-ink-2">Level</p>
						<p className="type-body text-ink">{levelText}</p>
					</div>
					<Field
						label="Group"
						htmlFor={`${id}-group`}
						hint="Pick one or type a new one."
						error={problems.group}>
						<TextInput
							value={draft.group}
							list={`${id}-groups`}
							maxLength={LIMITS.group}
							onChange={event => setDraft(current => ({ ...current, group: event.target.value }))}
						/>
					</Field>
					<datalist id={`${id}-groups`}>
						{groups.map(group => (
							<option key={group} value={group} />
						))}
					</datalist>
					<Field label="Form section" htmlFor={`${id}-section`} hint="Where the question lands in a form.">
						<Select
							value={draft.section}
							onChange={event => {
								const section = SECTIONS.find(candidate => candidate === event.target.value);
								if (section)
									setDraft(current => ({
										...current,
										section,
										question: { ...current.question, act: section }
									}));
							}}>
							{SECTIONS.map(section => (
								<option key={section} value={section}>
									{section}
								</option>
							))}
						</Select>
					</Field>
				</div>

				<Field label="Question Text" htmlFor={`${id}-label`} error={problems.label}>
					<TextInput
						value={question.label}
						maxLength={LIMITS.label}
						onChange={event => change({ label: event.target.value })}
					/>
				</Field>
				<Field label="Instructions to Observers" htmlFor={`${id}-hint`} optional>
					<TextInput
						value={question.hint ?? ""}
						maxLength={LIMITS.hint}
						onChange={event => change({ hint: event.target.value || undefined })}
					/>
				</Field>
				<Field
					label="Data column"
					htmlFor={`${id}-column`}
					hint="Answers go to this column. A form that copies the variable uses it as the question's ID."
					error={problems.column}>
					<TextInput
						value={question.exportColumn ?? ""}
						maxLength={LIMITS.column}
						spellCheck={false}
						autoComplete="off"
						className="font-mono"
						onChange={event => change({ exportColumn: event.target.value })}
					/>
				</Field>
				<Field label="Answer format" htmlFor={`${id}-format`}>
					<Select
						value={question.kind}
						onChange={event => {
							const kind = KINDS.find(candidate => candidate === event.target.value);
							if (kind) change(formatPatch(question, kind, timeZone));
						}}>
						{KINDS.map(kind => (
							<option key={kind} value={kind}>
								{FORMAT_LABEL[kind]}
							</option>
						))}
					</Select>
				</Field>
				{(question.kind === "one" || question.kind === "many") && (
					<DynamicOptionsEditor question={question} earlier={candidates} readOnly={false} onChange={change} />
				)}
				{question.kind === "number" && (
					<>
						<Field label="Number type" htmlFor={`${id}-number-mode`}>
							<Select
								value={question.numberMode ?? "integer"}
								onChange={event =>
									change({ numberMode: event.target.value === "decimal" ? "decimal" : undefined })
								}>
								<option value="integer">Whole number</option>
								<option value="decimal">Decimal number</option>
							</Select>
						</Field>
						<NumberBoundsEditor
							key={`${question.id}-${question.numberMode}`}
							question={question}
							readOnly={false}
							onChange={change}
						/>
					</>
				)}
				{question.kind === "dateTime" && (
					<DateTimeSettings question={question} readOnly={false} onChange={change} />
				)}
				{question.kind === "text" && (
					<TextSourceSettings question={question} readOnly={false} onChange={change} />
				)}
				<Checkbox
					id={`${id}-required`}
					checked={question.required ?? false}
					onCheckedChange={required => change({ required })}>
					Response required when question is visible
				</Checkbox>
				<ConditionEditor
					question={question}
					earlier={candidates}
					readOnly={false}
					onChange={change}
					naming={LIBRARY_NAMING}
				/>

				{problems.settings && (
					<Note tone="attention" live="polite">
						{problems.settings}
					</Note>
				)}

				<div className="flex flex-col gap-4 border-t border-rule pt-6">
					{!isNew && (
						<div className="type-small text-ink-2">
							<p>{FORMS_KEEP_COPY} Only future use changes.</p>
							{templates.length > 0 && (
								<p className="mt-1">
									{templates.length === 1
										? "1 form template will use the new version: "
										: `${templates.length} form templates will use the new version: `}
									{templates.map((template, index) => (
										<span key={template.id}>
											{index > 0 && ", "}
											{templateHref ? (
												<TextLink tone="ink" href={templateHref(template.id)}>
													{template.name}
												</TextLink>
											) : (
												template.name
											)}
										</span>
									))}
									.
								</p>
							)}
						</div>
					)}
					<SaveResult
						result={note}
						templateHref={templateHref}
						checking={busy === "checking"}
						onReload={onReload}
						onCheck={() => {
							if (!lost) return;
							// The button goes once the library answers, so focus waits on the one that stays.
							saveButton.current?.focus();
							void ask("checking", () => recheck(lost));
						}}
					/>
					<div className="flex flex-wrap gap-3">
						<Button
							ref={saveButton}
							variant="primary"
							icon="check"
							busy={busy !== null}
							busyLabel={busy === "checking" ? "Checking…" : "Saving…"}
							onClick={submit}>
							{isNew ? "Save variable" : "Save changes"}
						</Button>
						{dirty && (
							<Button
								variant="outline"
								icon="undo-2"
								disabled={busy !== null}
								onClick={() => {
									setDraft(baseline);
									setProblems({});
									// A save whose answer was lost is not discarded with these, so its note comes back.
									setResult(null);
								}}>
								Discard changes
							</Button>
						)}
					</div>
					<p role="status" className="type-small text-ink-2">
						{lost
							? "Not confirmed as saved"
							: dirty
								? "Unsaved changes"
								: isNew
									? "Nothing saved yet"
									: "All changes saved"}
					</p>
				</div>
			</div>

			<Dialog
				open={guard.leavingTo !== null}
				onOpenChange={open => {
					if (!open) guard.stay();
				}}
				title={leaving.title}
				description={leaving.description}
				footer={
					<>
						<DialogClose asChild>
							<Button variant="outline">Keep editing</Button>
						</DialogClose>
						<Button variant="danger-solid" icon="arrow-right" onClick={guard.leave}>
							{leaving.leave}
						</Button>
					</>
				}
			/>
		</Island>
	);
}

function SaveResult({
	result,
	templateHref,
	checking,
	onReload,
	onCheck
}: {
	result: NotSaved | null;
	templateHref?: (templateId: string) => string;
	checking: boolean;
	onReload: () => void;
	/** Asks again about a save whose answer was lost. */
	onCheck: () => void;
}) {
	if (!result) return null;
	if (result.status === "stale") {
		const lead = result.unsure ? `${PRODUCT_NAME} could not confirm the save.` : NOTHING;
		return (
			<Note tone="attention" live="assertive" className="wrap-anywhere">
				<span className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
					{result.inspect ? (
						<>
							<span>
								{lead} This variable changed since it was saved here. Open it to see the latest.
							</span>
							<TextLink href={result.inspect.href} arrow="right">
								{result.inspect.label}
							</TextLink>
						</>
					) : (
						<>
							<span>
								{lead} {STALE_COPY} Your edits stay here until you reload.
							</span>
							<Button variant="outline" size="sm" icon="rotate-cw" onClick={onReload}>
								Reload
							</Button>
						</>
					)}
				</span>
			</Note>
		);
	}
	if (result.status === "failed")
		return (
			<Note tone="attention" live="assertive" className="wrap-anywhere">
				{result.message}
			</Note>
		);
	if (result.status === "unconfirmed") {
		const { message, inspect, check } = result;
		return (
			<Note tone="attention" live="assertive" className="wrap-anywhere">
				<p>{message}</p>
				{inspect && (
					<p className="mt-2">
						<TextLink href={inspect.href} arrow="right">
							{inspect.label}
						</TextLink>
					</p>
				)}
				{check && (
					<Button
						variant="outline"
						size="sm"
						icon="rotate-cw"
						className="mt-3"
						busy={checking}
						busyLabel="Checking…"
						onClick={onCheck}>
						Check again
					</Button>
				)}
			</Note>
		);
	}
	const { refusal } = result;
	return (
		<Note tone="attention" live="assertive" className="wrap-anywhere">
			<p>{refusal.message}</p>
			{(refusal.variables.length > 0 || refusal.templates.length > 0) && (
				<ul className="mt-2 flex flex-col gap-1">
					{refusal.variables.map(variable => (
						<li key={variable.id}>
							<Mono>{variable.code}</Mono> {variable.label}
						</li>
					))}
					{refusal.templates.map(template => (
						<li key={template.id}>
							{templateHref ? (
								<TextLink tone="ink" href={templateHref(template.id)}>
									{template.name}
								</TextLink>
							) : (
								template.name
							)}{" "}
							(form template)
						</li>
					))}
				</ul>
			)}
		</Note>
	);
}
