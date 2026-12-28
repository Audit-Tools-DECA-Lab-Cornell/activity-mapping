"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { Icon } from "@/components/contour/Icon";
import { saveProblem } from "@/features/forms/QuestionSettings";
import type { RawDefinition, RawQuestion } from "@/features/forms/raw";
import { cx } from "@/lib/cx";

import type { Added } from "./LibraryPanel";
import { formatLabel, levelLabel, sortedEntries, sortedSites } from "./model";
import { alonePicks, alsoText, type RowState, rowStates, type Wording } from "./panel";
import { draftContext, pickVariables } from "./pick";
import type { LibraryEntry, LibrarySite, LibraryVariable } from "./schema";
import type { LibraryLoad } from "./source";
import { readRecent, suggestVariables } from "./suggest";

/** What "Add a question" needs from the draft editor to suggest library variables (WEB-72). */
export type QuestionSuggestions = {
	/** The editor's one library read, shared with "Add from library". */
	readonly load: LibraryLoad;
	/** Reads the library if it has not been read yet, as opening the dialog does. */
	readonly ensure: () => void;
	/** The draft as it is on screen now. */
	readonly raw: RawDefinition;
	/** Which questions Question settings offer to remove, so a reason never offers a Remove that is not there. */
	readonly removable: (question: RawQuestion) => boolean;
	/** Where the recent picks are kept: the organization and project, since a project's web address is unique only within its organization. */
	readonly recentScope: string;
	/** Adds the variable, with any parents it needs, as "Add from library" does. */
	readonly onPick: (added: Added) => void;
};

export type SuggestionRow = { readonly entry: LibraryEntry; readonly state: RowState };

export type SuggestionsView = {
	readonly rows: readonly SuggestionRow[];
	readonly sites: readonly LibrarySite[];
	/** The variable with any parents it needs, picked against the draft as it is now; null when it cannot be added. */
	readonly pick: (variable: LibraryVariable) => Added | null;
};

const NONE: SuggestionsView = { rows: [], sites: [], pick: () => null };

/**
 * The suggestions for the typed wording, each with its state by the panel's own rules: it can be added (and
 * what it also adds), it is in this form already, or why it cannot be added. Nothing while the library is
 * loading or could not be read, so the dialog works as it always has.
 */
export function useSuggestions(source: QuestionSuggestions | undefined, text: string): SuggestionsView {
	// Read once when the dialog opens; picks made while it is open close it.
	const [recent] = useState(() => (source ? readRecent(source.recentScope) : []));
	const library = source?.load.status === "done" ? source.load.library : null;
	const raw = source?.raw;
	const removable = source?.removable;
	const ordered = useMemo(() => {
		if (!library) return null;
		const sites = sortedSites(library.sites);
		const byId = new Map<string, LibraryVariable>(
			library.variables.map(entry => [entry.variable.id, entry.variable])
		);
		return { sites, entries: sortedEntries(library.variables, sites), byId };
	}, [library]);
	return useMemo(() => {
		if (!ordered || !raw || !removable) return NONE;
		const { sites, entries, byId } = ordered;
		const shown = suggestVariables(entries, text, recent).map(suggestion => suggestion.entry);
		if (shown.length === 0) return { ...NONE, sites };
		const draft = draftContext(raw);
		const wording: Wording = { removable, sites, target: "form" };
		const alone = alonePicks(
			draft,
			shown.map(entry => entry.variable),
			byId,
			saveProblem
		);
		const states = rowStates(draft, shown, alone, new Set(), byId, saveProblem, wording);
		const rows = shown.flatMap(entry => {
			const state = states.get(entry.variable.id);
			return state ? [{ entry, state }] : [];
		});
		const pick = (variable: LibraryVariable): Added | null => {
			// The copy time is the moment of the pick, and the draft is the one on screen now.
			const selection = pickVariables(draft, [variable], byId, saveProblem, new Date().toISOString());
			return selection.ok ? selection : null;
		};
		return { rows, sites, pick };
	}, [ordered, raw, removable, text, recent]);
}

export function suggestionOptionId(listId: string, variableId: string): string {
	return `${listId}-${variableId}`;
}

/**
 * The suggestions under the wording field: a listbox the field controls (the combobox pattern), so the
 * arrow keys move through it while focus stays in the field. A variable that cannot be added stays in the list
 * and says why; choosing it adds nothing.
 */
export function SuggestionList({
	id,
	view,
	active,
	onChoose,
	onActive
}: {
	readonly id: string;
	readonly view: SuggestionsView;
	readonly active: string | null;
	readonly onChoose: (row: SuggestionRow) => void;
	readonly onActive: (variableId: string) => void;
}) {
	return (
		<div className="flex flex-col gap-2">
			<p id={`${id}-label`} className="type-small font-semibold text-ink-2">
				From the library
			</p>
			<ul
				id={id}
				role="listbox"
				aria-labelledby={`${id}-label`}
				className="flex flex-col divide-y divide-rule overflow-hidden rounded-md border border-rule">
				{view.rows.map(row => (
					<SuggestionOption
						key={row.entry.variable.id}
						id={suggestionOptionId(id, row.entry.variable.id)}
						row={row}
						sites={view.sites}
						active={active === row.entry.variable.id}
						onChoose={() => onChoose(row)}
						onActive={() => onActive(row.entry.variable.id)}
					/>
				))}
			</ul>
		</div>
	);
}

function SuggestionOption({
	id,
	row,
	sites,
	active,
	onChoose,
	onActive
}: {
	readonly id: string;
	readonly row: SuggestionRow;
	readonly sites: readonly LibrarySite[];
	readonly active: boolean;
	readonly onChoose: () => void;
	readonly onActive: () => void;
}) {
	const { variable } = row.entry;
	const { state } = row;
	const addable = state.kind === "available";
	const also = addable ? alsoText(state) : null;
	const ref = useRef<HTMLLIElement>(null);
	useEffect(() => {
		// The dialog scrolls on a short screen: the option the arrow keys reach is brought into sight, focus
		// staying in the field.
		if (active) ref.current?.scrollIntoView?.({ block: "nearest" });
	}, [active]);
	return (
		<li
			ref={ref}
			id={id}
			role="option"
			aria-selected={active}
			aria-disabled={addable ? undefined : true}
			// Keep focus in the field: a press here chooses, it does not move focus.
			onMouseDown={event => event.preventDefault()}
			onMouseMove={onActive}
			onClick={onChoose}
			className={cx(
				"flex items-start gap-3 px-4 py-3",
				addable ? "cursor-pointer" : "cursor-default",
				active && "bg-well selected-bar"
			)}>
			<span className="mt-0.5 flex size-5.5 shrink-0 items-center justify-center text-ink-2">
				<Icon name={addable ? "plus" : state.kind === "in-form" ? "check" : "minus"} size={18} />
			</span>
			<span className="flex min-w-0 flex-col gap-0.5">
				<span className="flex flex-wrap items-baseline gap-x-3">
					<span className="type-mono-data text-ink">{variable.code}</span>
					<span className="font-semibold break-words text-ink">{variable.settings.label}</span>
				</span>
				<span className="type-small text-ink-2">
					{formatLabel(variable.settings.kind)} · {levelLabel(variable, sites)}
				</span>
				{also && <span className="type-small text-ink">{also}</span>}
				{state.kind === "in-form" && (
					<span className="type-small text-ink">
						<span className="font-semibold">In this form</span> · Question {state.number}
					</span>
				)}
				{state.kind === "blocked" && (
					<span className="type-small text-ink">
						<span className="font-semibold">Cannot be added. </span>
						{state.reason}
					</span>
				)}
			</span>
		</li>
	);
}
