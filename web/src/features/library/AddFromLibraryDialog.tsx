"use client";

import { type ReactNode, useDeferredValue, useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Field } from "@/components/contour/Field";
import { ScreenState } from "@/components/contour/ScreenState";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import { saveProblem } from "@/features/forms/QuestionSettings";
import type { RawDefinition } from "@/features/forms/raw";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { PRODUCT_NAME } from "@/lib/brand";
import { cx } from "@/lib/cx";
import { isNoAccess } from "@/lib/workspace/result";
import type { Failure } from "@/lib/workspace/types";

import { readDraftLibraryAction } from "./actions";
import {
	emptyLevelText,
	filterEntries,
	formatLabel,
	levelChips,
	levelCount,
	type LevelFilter,
	levelLabel,
	SEARCH_MAX,
	sortedEntries
} from "./model";
import { draftContext, type Pick, pickVariable } from "./pick";
import type { Library, LibraryEntry, LibraryVariable } from "./schema";
import { VariableDetails } from "./VariableDetails";

type Load =
	| { readonly status: "idle" | "loading" }
	| { readonly status: "failed"; readonly failure: Failure }
	| { readonly status: "done"; readonly library: Library };

/** Add a variable and its missing parents to the current draft. Save draft persists the copies. */
export function AddFromLibraryDialog({
	org,
	project,
	raw,
	onAdd
}: {
	org: string;
	project: string;
	/** The draft as the editor holds it now, unsaved edits included. */
	raw: RawDefinition;
	/** Takes the draft with the copy in place, and the copy's question. */
	onAdd: (pick: Extract<Pick, { ok: true }>) => void;
}) {
	const [open, setOpen] = useState(false);
	const [load, setLoad] = useState<Load>({ status: "idle" });
	const [query, setQuery] = useState("");
	const [level, setLevel] = useState<LevelFilter>("all");
	const [chosenId, setChosenId] = useState<string | null>(null);
	const reading = useRef(false);

	async function read() {
		if (reading.current) return;
		reading.current = true;
		setLoad({ status: "loading" });
		try {
			const result = await readDraftLibraryAction({ org, project });
			setLoad(
				result.status === "done"
					? { status: "done", library: result.library }
					: { status: "failed", failure: result.failure }
			);
		} catch (error) {
			// The call never came back (offline, signed out, an older page): the draft and its edits stay.
			const message = rejectionCopy(causeOf(error), "read", "").replace(/\s+/g, " ").trim();
			setLoad({ status: "failed", failure: { code: "unknown", kind: "retry", message } });
		} finally {
			reading.current = false;
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				setOpen(next);
				if (!next) return;
				setQuery("");
				setLevel("all");
				setChosenId(null);
				// Read once per editing session; a read that failed is tried again on the next open.
				if (load.status === "idle" || load.status === "failed") void read();
			}}
			size="lg"
			title="Add from library"
			description="Choose one variable. Required parent questions are included and shown before you add. Save the draft to keep the copies."
			trigger={
				<Button variant="outline" icon="book-open">
					Add from library
				</Button>
			}>
			{load.status === "done" ? (
				<Picker
					library={load.library}
					raw={raw}
					query={query}
					onQuery={setQuery}
					level={level}
					onLevel={setLevel}
					chosenId={chosenId}
					onChoose={setChosenId}
					onAdd={pick => {
						onAdd(pick);
						setOpen(false);
					}}
				/>
			) : load.status === "failed" ? (
				<ReadFailure failure={load.failure} onRetry={() => void read()} />
			) : (
				<ScreenState kind="loading" loadingLabel="Loading the library…" rows={4} headingLevel={3} />
			)}
		</Dialog>
	);
}

function ReadFailure({ failure, onRetry }: { failure: Failure; onRetry: () => void }) {
	const footer = (
		<div className="mt-6 flex flex-wrap items-center justify-end gap-3">
			<DialogClose asChild>
				<Button variant="outline">Close</Button>
			</DialogClose>
		</div>
	);
	if (isNoAccess(failure) || failure.code === "not_found" || failure.code === "bad_request")
		return (
			<>
				<ScreenState
					kind="no-access"
					headingLevel={3}
					title="Couldn't open the library."
					body={failure.message}
				/>
				{footer}
			</>
		);
	return (
		<>
			<ScreenState
				kind="error"
				headingLevel={3}
				title={failure.kind === "sign-in" ? "You were signed out." : "Couldn't load the library."}
				body={
					failure.kind === "sign-in"
						? `Your draft and its unsaved edits are still here. Open ${PRODUCT_NAME} in another tab, sign in, then try again here.`
						: failure.message
				}
				actions={
					<Button variant="outline" icon="rotate-cw" onClick={onRetry}>
						Try again
					</Button>
				}
			/>
			{footer}
		</>
	);
}

function Picker({
	library,
	raw,
	query,
	onQuery,
	level,
	onLevel,
	chosenId,
	onChoose,
	onAdd
}: {
	library: Library;
	raw: RawDefinition;
	query: string;
	onQuery: (query: string) => void;
	level: LevelFilter;
	onLevel: (level: LevelFilter) => void;
	chosenId: string | null;
	onChoose: (id: string | null) => void;
	onAdd: (pick: Extract<Pick, { ok: true }>) => void;
}) {
	const id = useId();
	const deferredQuery = useDeferredValue(query);
	const entries = useMemo(() => sortedEntries(library.variables, library.sites), [library]);
	const byId = useMemo(
		() => new Map<string, LibraryVariable>(library.variables.map(entry => [entry.variable.id, entry.variable])),
		[library]
	);
	// The dialog is modal, so the draft cannot change while it is open: each variable is checked once.
	const picks = useMemo(() => {
		const draft = draftContext(raw);
		return new Map<string, Pick>(
			library.variables.map(entry => [entry.variable.id, pickVariable(draft, entry.variable, byId, saveProblem)])
		);
	}, [raw, library, byId]);
	const levels = useMemo(() => levelChips(entries, library.sites, "project"), [entries, library.sites]);

	const shown = filterEntries(entries, { level, group: null, format: null, q: deferredQuery });
	const chosen = shown.find(entry => entry.variable.id === chosenId);
	const chosenPick = chosen ? picks.get(chosen.variable.id) : undefined;
	const addable = chosenPick?.ok ? chosenPick : null;

	let list: ReactNode;
	if (levelCount(entries, level) === 0) {
		const empty = emptyLevelText(level, "project");
		list = (
			<ScreenState
				kind="empty"
				icon="book-open"
				headingLevel={3}
				title={empty.title}
				body={empty.body}
				actions={
					level === "all" ? undefined : (
						<Button variant="outline" onClick={() => onLevel("all")}>
							Show every level
						</Button>
					)
				}
			/>
		);
	} else if (shown.length === 0) {
		list = (
			<ScreenState
				kind="filtered"
				icon="funnel"
				headingLevel={3}
				title="No variables match this search"
				body="Change or clear the search to see more variables."
				actions={
					<Button
						variant="ink"
						icon="x"
						onClick={() => {
							onQuery("");
							onLevel("all");
						}}>
						Clear search
					</Button>
				}
			/>
		);
	} else {
		list = (
			<fieldset className="min-w-0">
				<legend className="sr-only">Variable to add</legend>
				<ul aria-label="Variables this project can use" className="flex flex-col divide-y divide-rule">
					{shown.map(entry => (
						<VariableRow
							key={entry.variable.id}
							name={`${id}-variable`}
							entry={entry}
							library={library}
							byId={byId}
							pick={picks.get(entry.variable.id)}
							chosen={entry.variable.id === chosenId}
							onChoose={() => onChoose(entry.variable.id)}
						/>
					))}
				</ul>
			</fieldset>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			<div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
				<Field label="Search variables" htmlFor={`${id}-search`}>
					<TextInput
						id={`${id}-search`}
						type="search"
						leadingIcon="search"
						placeholder="Code, name, data column or answer option"
						value={query}
						maxLength={SEARCH_MAX}
						onChange={event => onQuery(event.target.value)}
						autoComplete="off"
						spellCheck={false}
					/>
				</Field>
				<Field label="Level" htmlFor={`${id}-level`}>
					<Select
						id={`${id}-level`}
						value={level}
						onChange={event => {
							const next = levels.find(option => option.value === event.target.value);
							if (next) onLevel(next.value);
						}}>
						{levels.map(option => (
							<option key={option.value} value={option.value}>
								{`${option.value === "all" ? "All levels" : option.site ? `Site · ${option.label}` : option.label} (${option.count})`}
							</option>
						))}
					</Select>
				</Field>
			</div>
			<p role="status" className="type-small text-ink-2">
				{`${shown.length} of ${entries.length} shown`}
			</p>
			<div
				role="region"
				aria-label="Variables"
				// From 640 px the list scrolls inside the dialog, so the search stays in view; the region takes focus
				// for scrolling by keyboard. On a phone the whole dialog scrolls.
				tabIndex={0}
				className="rounded-tile border border-line sm:max-h-[min(28rem,55dvh)] sm:overflow-y-auto">
				{list}
			</div>
			{/* Pinned to the bottom of the dialog while it scrolls, so Add is always in reach. */}
			<div className="sticky bottom-0 -mx-6 -mb-6 flex flex-wrap items-center justify-end gap-3 border-t border-line bg-island px-6 pt-4 pb-6">
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button
					variant="primary"
					icon="plus"
					disabled={addable === null}
					disabledReason="Choose a variable to add first."
					onClick={() => {
						if (addable && chosen) {
							const fresh = pickVariable(draftContext(raw), chosen.variable, byId, saveProblem);
							if (fresh.ok) onAdd(fresh);
						}
					}}>
					{addable && addable.questions.length > 1
						? `Add ${addable.questions.length} questions`
						: chosen
							? `Add ${chosen.variable.code}`
							: "Add question"}
				</Button>
			</div>
		</div>
	);
}

function VariableRow({
	name,
	entry,
	library,
	byId,
	pick,
	chosen,
	onChoose
}: {
	name: string;
	entry: LibraryEntry;
	library: Library;
	byId: ReadonlyMap<string, LibraryVariable>;
	pick: Pick | undefined;
	chosen: boolean;
	onChoose: () => void;
}) {
	const { variable } = entry;
	const rowId = `library-pick-${variable.id}`;
	const summary = (
		<span className="flex min-w-0 flex-col gap-1">
			<span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<span className="type-mono-data text-ink">{variable.code}</span>
				<span className="font-semibold text-ink">{variable.settings.label}</span>
			</span>
			<span className="flex flex-wrap gap-x-2 type-small text-ink-2">
				<span>{formatLabel(variable.settings.kind)}</span>
				<span aria-hidden="true">·</span>
				<span>{levelLabel(variable, library.sites)}</span>
				<span aria-hidden="true">·</span>
				<span>{variable.group}</span>
			</span>
		</span>
	);

	if (pick && !pick.ok)
		return (
			<li className="flex flex-col gap-2 px-4 py-3">
				{summary}
				<p className="type-small text-ink">
					<span className="font-semibold">
						{pick.kind === "in-form" ? "In this form. " : "Cannot be added. "}
					</span>
					{pick.reason}
				</p>
			</li>
		);

	return (
		<li className={cx("flex flex-col", chosen && "bg-well")}>
			<label htmlFor={rowId} className="flex cursor-pointer items-start gap-3 px-4 py-3">
				<input
					id={rowId}
					type="radio"
					name={name}
					value={variable.id}
					checked={chosen}
					onChange={onChoose}
					className="mt-1 size-5 shrink-0 cursor-pointer accent-ink"
				/>
				{summary}
			</label>
			{chosen && (
				<div className="flex flex-col gap-4 px-4 pb-4 sm:pl-12">
					<p className="type-body text-ink">
						{`Adds question ${variable.settings.exportColumn} in the ${variable.section} section, after any required parents, with its own copy of this wording and these settings. Later changes to the library do not change it.`}
					</p>
					{pick?.ok && pick.questions.length > 1 && (
						<p className="type-small text-ink" role="status">
							Also adds{" "}
							{pick.questions
								.filter(question => question.librarySource?.variableId !== variable.id)
								.map(question => question.code)
								.join(", ")}
							, needed by this variable. All {pick.questions.length} questions will be added together.
						</p>
					)}
					<VariableDetails variable={variable} byId={byId} universalNote={false} labelWidth="max-content" />
				</div>
			)}
		</li>
	);
}
