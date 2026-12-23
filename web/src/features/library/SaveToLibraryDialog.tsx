"use client";

import { useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Checkbox } from "@/components/contour/Checkbox";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Field } from "@/components/contour/Field";
import { Mono } from "@/components/contour/Mono";
import { Note } from "@/components/contour/Note";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";

import type { RawDefinition, RawQuestion } from "../forms/raw";
import { CODE_PATTERN, type CreateItem, type LevelChoice, LIMITS, type SaveRefusal, takenCodes } from "./authoring";
import { LEVEL_LABEL } from "./model";
import {
	checkLostSave,
	type LinkedVariable,
	type LostSave,
	lostSaveNote,
	parentPlan,
	planSentence,
	saveItems,
	sentVariables
} from "./save-to-library";
import type { LibraryVariable } from "./schema";
import type { LibraryOnScreen } from "./source";

const NOTHING = "Nothing was saved.";

/** What the library's create answered: the variables by request key, why not, or no answer at all. */
export type CreateOutcome =
	| { readonly status: "created"; readonly variables: ReadonlyMap<string, LibraryVariable> }
	| { readonly status: "refused"; readonly refusal: SaveRefusal }
	/** No answer, or a failure on the library's side: it may have been created. Read before saying more. */
	| { readonly status: "unconfirmed" }
	| { readonly status: "failed"; readonly message: string };

export type SaveToLibraryDialogProps = {
	question: RawQuestion;
	raw: RawDefinition;
	/** The project's library as the editor read it, and whether it is being read again. */
	load: LibraryOnScreen;
	/** The levels this person may save to here (`levelChoices`). */
	choices: readonly LevelChoice[];
	/** Sends the one or two create items. */
	create: (items: CreateItem[]) => Promise<CreateOutcome>;
	/** The questions now in the library, each with its variable. The draft stores their sources at its next save. */
	onLinked: (linked: readonly LinkedVariable[]) => void;
	/** This question's earlier save whose answer never came back. The form editor keeps it while this is closed. */
	lost: LostSave | null;
	/** Keeps a save whose answer never came back, and reads the library again. */
	onLost: (lost: LostSave) => void;
	/** Reads the library again, for what became of `lost`. */
	onCheck: () => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Where focus goes when the dialog closes, once the page has changed. */
	returnFocus?: () => HTMLElement | null;
};

/**
 * "Save to library" on a form question (LIBRARY-UI.md 5.3): level, group and code, the data column shown, and
 * the one parent its display rule may bring. A parent on a lower level is refused with the level to use; two
 * unsaved parents ask for one to be saved first. After saving, the question gains its source tag; the draft
 * shows unsaved until its next ordinary save. After an unconfirmed create, the library is read again and any
 * variable with the code is offered to inspect and use, never adopted on its own, also after this is closed and
 * opened again.
 */
export function SaveToLibraryDialog({
	question,
	raw,
	load,
	choices,
	create,
	onLinked,
	lost,
	onLost,
	onCheck,
	open,
	onOpenChange,
	returnFocus
}: SaveToLibraryDialogProps) {
	const id = useId();
	// Opened again after a save that was not answered, it holds what that save sent.
	const [filter, setFilter] = useState(lost?.target.filter ?? null);
	const [group, setGroup] = useState(lost?.group ?? "");
	const [code, setCode] = useState(
		() => lost?.variables.find(each => each.questionId === question.id)?.code ?? question.code
	);
	const [withParent, setWithParent] = useState(lost?.withParent ?? true);
	const [problems, setProblems] = useState<{ code?: string; group?: string }>({});
	const [failure, setFailure] = useState<SaveRefusal | { message: string } | null>(null);
	// Its own state and no transition: React holds every navigation until a transition's request is answered.
	const [sending, setSending] = useState(false);
	const saveButton = useRef<HTMLButtonElement>(null);

	// By its own name, since the list may be a newer one after the library was read again.
	const target = choices.find(choice => choice.filter === filter) ?? choices[0];
	const variables = useMemo(() => load.library.variables.map(entry => entry.variable), [load.library]);
	const byId = useMemo(() => new Map(variables.map(variable => [variable.id, variable])), [variables]);
	const groups = useMemo(() => [...new Set(variables.map(variable => variable.group))].sort(), [variables]);
	const plan = target ? parentPlan(question, raw, byId, target) : null;
	const sentence = plan ? planSentence(plan, question) : null;

	const check = lost && checkLostSave(lost, load);
	const checking = check?.kind === "checking";
	// Another save is on its way: what became of the one before it is said again once this one is answered.
	const note = lost && check && !sending ? lostSaveNote(lost, check) : null;

	if (!target || !plan) return null;

	function link(linked: readonly LinkedVariable[]) {
		onLinked(linked);
		onOpenChange(false);
	}

	function submit() {
		if (!target || !plan) return;
		const taken = takenCodes(variables, target);
		const found: { code?: string; group?: string } = {};
		if (!CODE_PATTERN.test(code.trim()))
			found.code = "Start with a letter, then use up to 100 letters, numbers, dashes and underscores.";
		else if (taken.has(code.trim()))
			found.code = `This library already has a variable with the code ${code.trim()}.`;
		if (group.trim() === "") found.group = "Choose a group or type a new one.";
		setProblems(found);
		setFailure(null);
		if (Object.keys(found).length > 0) return;
		const items = saveItems(question, plan, { target, group, code, withParent });
		if (!items) return;
		void send(items, sentVariables(items, question, plan), target);
	}

	async function send(items: CreateItem[], sent: LostSave["variables"], to: LevelChoice) {
		setSending(true);
		try {
			let outcome: CreateOutcome;
			try {
				outcome = await create(items);
			} catch (error) {
				// Known not to have run: say so. Otherwise it may have been created: read before saying more.
				const cause = causeOf(error);
				if (cause !== "unknown") return setFailure({ message: rejectionCopy(cause, "kept", NOTHING) });
				outcome = { status: "unconfirmed" };
			}
			switch (outcome.status) {
				case "created": {
					const { variables: made } = outcome;
					return link(
						sent.flatMap(each => {
							const variable = made.get(each.clientKey);
							return variable ? [{ ...each, variable }] : [];
						})
					);
				}
				case "refused":
					if (outcome.refusal.fields.code) {
						setProblems({ code: outcome.refusal.fields.code });
						// The save before it may be what holds the code now.
						if (lost) onCheck();
					}
					return setFailure(outcome.refusal);
				case "failed":
					return setFailure({ message: outcome.message });
				case "unconfirmed":
					// The library is read again, and shown for the manager to judge.
					return onLost({ target: to, group, withParent, variables: sent });
			}
		} finally {
			setSending(false);
		}
	}

	const blocked =
		plan.kind === "lower-level" || ((plan.kind === "parent-first" || plan.kind === "parent-differs") && withParent);
	const lower =
		plan.kind === "lower-level"
			? choices.find(choice => choice.level === plan.level && choice.siteId === plan.siteId)
			: undefined;
	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				if (!sending) onOpenChange(next);
			}}
			onCloseAutoFocus={event => {
				const place = returnFocus?.();
				if (!place) return;
				event.preventDefault();
				place.focus();
			}}
			className="wrap-anywhere"
			title="Save to library"
			description="The question becomes a variable other forms can add. This form keeps its question as it is."
			footer={
				<>
					<DialogClose asChild>
						<Button variant="outline" disabled={sending}>
							Cancel
						</Button>
					</DialogClose>
					{!blocked && (
						<Button
							ref={saveButton}
							variant="primary"
							icon="book-open"
							busy={sending || checking}
							busyLabel={sending ? "Saving…" : "Checking…"}
							onClick={submit}>
							Save to library
						</Button>
					)}
				</>
			}>
			<div className="flex flex-col gap-5">
				<Field label="Level" htmlFor={`${id}-level`}>
					<Select value={target.filter} onChange={event => setFilter(event.target.value)}>
						{choices.map(choice => (
							<option key={choice.filter} value={choice.filter}>
								{choice.label}
							</option>
						))}
					</Select>
				</Field>
				<Field label="Group" htmlFor={`${id}-group`} hint="Pick one or type a new one." error={problems.group}>
					<TextInput
						value={group}
						list={`${id}-groups`}
						maxLength={LIMITS.group}
						onChange={event => setGroup(event.target.value)}
					/>
				</Field>
				<datalist id={`${id}-groups`}>
					{groups.map(name => (
						<option key={name} value={name} />
					))}
				</datalist>
				<Field label="Code" htmlFor={`${id}-code`} error={problems.code}>
					<TextInput
						value={code}
						maxLength={LIMITS.code}
						spellCheck={false}
						autoComplete="off"
						onChange={event => setCode(event.target.value)}
					/>
				</Field>
				<div className="flex flex-col gap-1">
					<p className="type-mono-label text-ink-2">Data column</p>
					<Mono className="text-ink">{question.id}</Mono>
					<p className="type-small text-ink-2">{"The question's ID becomes the variable's data column."}</p>
				</div>

				{plan.kind === "with-parent" && sentence && (
					<Checkbox id={`${id}-parent`} checked={withParent} onCheckedChange={setWithParent}>
						{sentence}
					</Checkbox>
				)}
				{plan.kind === "with-parent" && !withParent && (
					<p className="type-small text-ink-2">The variable is saved without its display rule.</p>
				)}
				{(plan.kind === "parent-first" || plan.kind === "parent-differs") && sentence && (
					<>
						<p className="type-body text-ink">{sentence}</p>
						<Checkbox
							id={`${id}-without-rule`}
							checked={!withParent}
							onCheckedChange={without => setWithParent(!without)}>
							Save this question without its rule
						</Checkbox>
					</>
				)}
				{plan.kind === "lower-level" && sentence && (
					<div className="flex flex-col gap-3">
						<p className="type-body text-ink">{sentence}</p>
						{lower && (
							<div>
								<Button variant="outline" onClick={() => setFilter(lower.filter)}>
									Use the {LEVEL_LABEL[plan.level]} library
								</Button>
							</div>
						)}
					</div>
				)}

				{failure && (
					<Note tone="attention" live="assertive">
						<p>{failure.message}</p>
						{"variables" in failure && failure.variables.length > 0 && (
							<ul className="mt-2 flex flex-col gap-1">
								{failure.variables.map(variable => (
									<li key={variable.id}>
										<Mono>{variable.code}</Mono> {variable.label}
									</li>
								))}
							</ul>
						)}
					</Note>
				)}
				{note && (
					<Note tone="attention" live="assertive">
						<p>{note.message}</p>
						{note.again && (
							<Button
								variant="outline"
								size="sm"
								icon="rotate-cw"
								className="mt-3"
								onClick={() => {
									// The button goes while the library is read, so focus waits on the one that stays.
									saveButton.current?.focus();
									onCheck();
								}}>
								Check again
							</Button>
						)}
					</Note>
				)}
				{note?.now && (
					<div className="flex flex-col gap-3">
						<p className="type-body text-ink">{note.now}</p>
						{note.use.length > 0 && (
							<div className="flex flex-wrap items-center gap-3">
								<ul className="flex flex-col gap-1">
									{note.use.map(({ variable }) => (
										<li key={variable.id} className="type-body text-ink">
											<Mono>{variable.code}</Mono> {variable.settings.label}
										</li>
									))}
								</ul>
								<Button variant="outline" size="sm" onClick={() => link(note.use)}>
									{note.useLabel}
								</Button>
							</div>
						)}
					</div>
				)}
			</div>
		</Dialog>
	);
}
