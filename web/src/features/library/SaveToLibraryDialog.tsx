"use client";

import { type RefObject, useId, useMemo, useState, useTransition } from "react";

import { Button } from "@/components/contour/Button";
import { Checkbox } from "@/components/contour/Checkbox";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Field } from "@/components/contour/Field";
import { Mono } from "@/components/contour/Mono";
import { Note } from "@/components/contour/Note";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { PRODUCT_NAME } from "@/lib/brand";
import type { LibrarySource } from "@/lib/forms";

import type { RawDefinition, RawQuestion } from "../forms/raw";
import { CODE_PATTERN, type CreateItem, type LevelChoice, LIMITS, type SaveRefusal, takenCodes } from "./authoring";
import { LEVEL_LABEL } from "./model";
import {
	adoptionCandidates,
	CHILD_KEY,
	PARENT_KEY,
	parentPlan,
	planSentence,
	savedTag,
	saveItems
} from "./save-to-library";
import type { LibraryVariable } from "./schema";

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
	/** The project's library as the editor read it. */
	variables: readonly LibraryVariable[];
	/** The levels this person may save to here (`levelChoices`). */
	choices: readonly LevelChoice[];
	/** Sends the one or two create items. */
	create: (items: CreateItem[]) => Promise<CreateOutcome>;
	/** Reads the library again after an unconfirmed create, to show what is there now. */
	reread: () => Promise<readonly LibraryVariable[] | null>;
	/** The source tags the saved questions carry now, by question ID. The draft stores them at its next save. */
	onTagged: (tags: ReadonlyMap<string, LibrarySource>) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Where focus goes when the dialog closes: the button that opened it, when it is still there. */
	returnFocus?: RefObject<HTMLElement | null>;
};

/**
 * "Save to library" on a form question (LIBRARY-UI.md 5.3): level, group and code, the data column shown, and
 * the one parent its display rule may bring. A parent on a lower level is refused with the level to use; two
 * unsaved parents ask for one to be saved first. After saving, the question gains its source tag; the draft
 * shows unsaved until its next ordinary save. After an unconfirmed create, the library is read again and any
 * variable with the code is offered to inspect and use, never adopted on its own.
 */
export function SaveToLibraryDialog({
	question,
	raw,
	variables,
	choices,
	create,
	reread,
	onTagged,
	open,
	onOpenChange,
	returnFocus
}: SaveToLibraryDialogProps) {
	const id = useId();
	const [choiceIndex, setChoiceIndex] = useState(0);
	const [group, setGroup] = useState("");
	const [code, setCode] = useState(question.code);
	const [withParent, setWithParent] = useState(true);
	const [problems, setProblems] = useState<{ code?: string; group?: string }>({});
	const [failure, setFailure] = useState<SaveRefusal | { message: string } | null>(null);
	const [candidates, setCandidates] = useState<readonly LibraryVariable[]>([]);
	const [pending, start] = useTransition();

	const target = choices[choiceIndex] ?? choices[0];
	const byId = useMemo(() => new Map(variables.map(variable => [variable.id, variable])), [variables]);
	const groups = useMemo(() => [...new Set(variables.map(variable => variable.group))].sort(), [variables]);
	const plan = target ? parentPlan(question, raw, byId, target) : null;
	const sentence = plan ? planSentence(plan, question) : null;

	if (!target || !plan) return null;

	function tagsFor(created: ReadonlyMap<string, LibraryVariable>, at: string): Map<string, LibrarySource> {
		const tags = new Map<string, LibrarySource>();
		const child = created.get(CHILD_KEY);
		if (child) tags.set(question.id, savedTag(child, at));
		const parent = created.get(PARENT_KEY);
		if (parent && plan?.kind === "with-parent") tags.set(plan.parent.id, savedTag(parent, at));
		return tags;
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
		setCandidates([]);
		if (Object.keys(found).length > 0) return;
		const items = saveItems(question, plan, { target, group, code, withParent });
		if (!items) return;
		start(async () => {
			let outcome: CreateOutcome;
			try {
				outcome = await create(items);
			} catch (error) {
				// Known not to have run: say so. Otherwise it may have been created: read before saying more.
				const cause = causeOf(error);
				if (cause !== "unknown") return setFailure({ message: rejectionCopy(cause, "kept", NOTHING) });
				outcome = { status: "unconfirmed" };
			}
			if (outcome.status === "created") {
				onTagged(tagsFor(outcome.variables, new Date().toISOString()));
				onOpenChange(false);
				return;
			}
			if (outcome.status === "refused") {
				if (outcome.refusal.fields.code) setProblems({ code: outcome.refusal.fields.code });
				return setFailure(outcome.refusal);
			}
			if (outcome.status === "failed") return setFailure({ message: outcome.message });
			// Not confirmed: read the library again and show what has the codes now, for the manager to judge.
			const now = await reread().catch(() => null);
			const codes = items.map(item => String(item.code));
			setCandidates(now ? adoptionCandidates(now, target, codes) : []);
			setFailure({
				message: now
					? `${PRODUCT_NAME} did not confirm the save. Check the library below before you try again.`
					: `${PRODUCT_NAME} did not confirm the save, and the library could not be read. Reload the page before you try again.`
			});
		});
	}

	const blocked =
		plan.kind === "lower-level" || ((plan.kind === "parent-first" || plan.kind === "parent-differs") && withParent);
	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				if (!pending) onOpenChange(next);
			}}
			onCloseAutoFocus={event => {
				if (!returnFocus?.current?.isConnected) return;
				event.preventDefault();
				returnFocus.current.focus();
			}}
			title="Save to library"
			description="The question becomes a variable other forms can add. This form keeps its question as it is."
			footer={
				<>
					<DialogClose asChild>
						<Button variant="outline" disabled={pending}>
							Cancel
						</Button>
					</DialogClose>
					{!blocked && (
						<Button variant="primary" icon="book-open" busy={pending} busyLabel="Saving…" onClick={submit}>
							Save to library
						</Button>
					)}
				</>
			}>
			<div className="flex flex-col gap-5">
				<Field label="Level" htmlFor={`${id}-level`}>
					<Select value={String(choiceIndex)} onChange={event => setChoiceIndex(Number(event.target.value))}>
						{choices.map((choice, index) => (
							<option key={choice.filter} value={index}>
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
						{choices.some(choice => choice.level === plan.level && choice.siteId === plan.siteId) && (
							<div>
								<Button
									variant="outline"
									onClick={() =>
										setChoiceIndex(
											choices.findIndex(
												choice => choice.level === plan.level && choice.siteId === plan.siteId
											)
										)
									}>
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
				{candidates.length > 0 && (
					<div className="flex flex-col gap-3">
						<p className="type-body text-ink">
							The {target.label} library now has{" "}
							{candidates.map(candidate => candidate.code).join(" and ")}. If it is the one you saved, use
							it for this question.
						</p>
						{candidates
							.filter(candidate => candidate.code === code.trim())
							.map(candidate => (
								<div key={candidate.id} className="flex flex-wrap items-center gap-3">
									<span className="type-body text-ink">
										<Mono>{candidate.code}</Mono> {candidate.settings.label}
									</span>
									<Button
										variant="outline"
										size="sm"
										onClick={() => {
											onTagged(
												new Map([[question.id, savedTag(candidate, new Date().toISOString())]])
											);
											onOpenChange(false);
										}}>
										Use {candidate.code} for this question
									</Button>
								</div>
							))}
					</div>
				)}
			</div>
		</Dialog>
	);
}
