"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useDeferredValue,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState
} from "react";

import { Button } from "@/components/contour/Button";
import { buttonClasses } from "@/components/contour/buttonClasses";
import { Checkbox } from "@/components/contour/Checkbox";
import { Field } from "@/components/contour/Field";
import { Icon } from "@/components/contour/Icon";
import { IconButton } from "@/components/contour/IconButton";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/contour/Menu";
import { ScreenState } from "@/components/contour/ScreenState";
import { TextInput } from "@/components/contour/TextInput";
import { saveProblem } from "@/features/forms/QuestionSettings";
import type { RawDefinition, RawQuestion } from "@/features/forms/raw";
import { PRODUCT_NAME } from "@/lib/brand";
import { cx } from "@/lib/cx";
import { isNoAccess } from "@/lib/workspace/result";
import type { Failure } from "@/lib/workspace/types";

import {
	emptyLevelText,
	filterEntries,
	formatLabel,
	levelChips,
	levelCount,
	type LevelFilter,
	levelLabel,
	SEARCH_MAX,
	sortedEntries,
	sortedSites
} from "./model";
import {
	addLabel,
	alonePicks,
	alsoText,
	footerNotes,
	groupedEntries,
	type RowState,
	rowStates,
	selectionOf,
	selectionProblem,
	tickedVariables,
	tickRefusal,
	type Wording
} from "./panel";
import { draftContext, type Selection } from "./pick";
import type { LibraryEntry, LibrarySite, LibraryVariable } from "./schema";
import { type LibraryLoad, retryHelps } from "./source";
import { UsageLine } from "./SourceDetails";
import { VariableDetails } from "./VariableDetails";

/** What the panel keeps while it is open: in the editor, so turning a tablet or resizing a window loses nothing. */
export type PickerState = {
	readonly query: string;
	readonly level: LevelFilter;
	/** The ticked variables' UUIDs. */
	readonly ticked: ReadonlySet<string>;
	/** Group names folded shut. */
	readonly collapsed: ReadonlySet<string>;
	/** Rows whose details are open, by UUID. */
	readonly expanded: ReadonlySet<string>;
	/** Rows whose tick was refused because the variable could not join the others, by UUID. */
	readonly refused: ReadonlySet<string>;
};

const START: PickerState = {
	query: "",
	level: "all",
	ticked: new Set(),
	collapsed: new Set(),
	expanded: new Set(),
	refused: new Set()
};

export function usePickerState() {
	const [state, setState] = useState<PickerState>(START);
	const update = useCallback((patch: (current: PickerState) => Partial<PickerState>) => {
		setState(current => ({ ...current, ...patch(current) }));
	}, []);
	const reset = useCallback(() => setState(START), []);
	return { state, update, reset };
}

export type Picker = ReturnType<typeof usePickerState>;
export type Added = Extract<Selection, { ok: true }>;

function toggled<T>(set: ReadonlySet<T>, value: T): Set<T> {
	const next = new Set(set);
	if (!next.delete(value)) next.add(value);
	return next;
}

function without<T>(set: ReadonlySet<T>, value: T): Set<T> {
	const next = new Set(set);
	next.delete(value);
	return next;
}

/** Whether focus has left every element: the one that had it was taken off the page. */
function focusLost(): boolean {
	return !document.activeElement || document.activeElement === document.body;
}

/**
 * "Add from library" (LIBRARY-UI.md 5.1, WEB-65). From 1024 px a panel takes the place of the question's
 * settings and the collector view, so the question list stays in sight; below that it is a full-height
 * sheet over the editor. Both show the same picker: search, level chips, groups, a tick per variable, each
 * row's state and details, and a footer that counts every question Add inserts, parents included. The
 * ticked variables go through the picker (pick.ts) together, so a parent two of them need comes once.
 * Closing in any way returns focus to "Add from library".
 */
export function LibraryPanel({
	id,
	mode,
	open,
	picker,
	load,
	raw,
	removable,
	onRetry,
	onAdd,
	onClose,
	returnFocus,
	target = "form"
}: {
	/** For the opening button's aria-controls. */
	id: string;
	mode: "inline" | "sheet";
	open: boolean;
	picker: Picker;
	load: LibraryLoad;
	/** The draft as the editor holds it now, unsaved edits included. */
	raw: RawDefinition;
	/** Whether Question settings offer Remove for a question, so a row says "Remove Age1 first" only then. */
	removable: (question: RawQuestion) => boolean;
	onRetry: () => void;
	/** Takes the draft with every copy in place; the panel then closes. */
	onAdd: (added: Added) => void;
	onClose: () => void;
	returnFocus: RefObject<HTMLButtonElement | null>;
	/**
	 * What the copies join: a form's draft (5.1), or a form template's list (6.2), where the library is the
	 * organization's, a variable keeps the place the manager gives it and no round is kept from the content.
	 */
	target?: "form" | "template";
}) {
	const headingId = useId();
	const descriptionId = useId();
	const sheetHeading = useRef<HTMLHeadingElement>(null);
	const description =
		target === "template"
			? "Tick the variables to add. A variable whose rule needs another brings that one too. Save the template to keep them."
			: "Tick the variables to add. A variable whose rule needs another brings that one too. Save the draft to keep the copies.";

	if (mode === "sheet")
		return (
			<DialogPrimitive.Root open={open} onOpenChange={next => !next && onClose()}>
				<DialogPrimitive.Portal>
					<DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in" />
					<DialogPrimitive.Content
						id={id}
						aria-describedby={descriptionId}
						onCloseAutoFocus={event => {
							event.preventDefault();
							// Also called when the window widens past 1024 px with the sheet open: the sheet goes, the
							// panel beside the list has taken focus by then, and focus stays there.
							if (focusLost()) returnFocus.current?.focus();
						}}
						className={cx(
							"fixed inset-y-0 right-0 z-50 flex w-full flex-col overflow-y-auto bg-island text-ink wrap-anywhere",
							"md:max-w-160 md:border-l md:border-line md:shadow-ledge",
							"data-[state=closed]:animate-fade-out data-[state=open]:animate-rise-in"
						)}>
						<PanelContent
							mode="sheet"
							title={
								<DialogPrimitive.Title
									ref={sheetHeading}
									tabIndex={-1}
									className="type-section outline-none">
									Library
								</DialogPrimitive.Title>
							}
							heading={sheetHeading}
							description={
								<DialogPrimitive.Description id={descriptionId} className="type-small text-ink-2">
									{description}
								</DialogPrimitive.Description>
							}
							picker={picker}
							load={load}
							raw={raw}
							removable={removable}
							onRetry={onRetry}
							onAdd={onAdd}
							onClose={onClose}
							target={target}
						/>
					</DialogPrimitive.Content>
				</DialogPrimitive.Portal>
			</DialogPrimitive.Root>
		);

	if (!open) return null;
	return (
		<InlinePanel id={id} headingId={headingId} descriptionId={descriptionId} onClose={onClose}>
			{heading => (
				<PanelContent
					mode="inline"
					title={
						<h2 id={headingId} ref={heading} tabIndex={-1} className="type-section outline-none">
							Library
						</h2>
					}
					heading={heading}
					description={
						<p id={descriptionId} className="type-small text-ink-2">
							{description}
						</p>
					}
					picker={picker}
					load={load}
					raw={raw}
					removable={removable}
					onRetry={onRetry}
					onAdd={onAdd}
					onClose={onClose}
					target={target}
				/>
			)}
		</InlinePanel>
	);
}

/** The panel in the editor's grid. Focus moves to its heading as it opens; Esc inside it closes it. */
function InlinePanel({
	id,
	headingId,
	descriptionId,
	onClose,
	children
}: {
	id: string;
	headingId: string;
	descriptionId: string;
	onClose: () => void;
	children: (heading: RefObject<HTMLHeadingElement | null>) => ReactNode;
}) {
	const section = useRef<HTMLElement>(null);
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus({ preventScroll: true });
		// Bring the whole panel into view, footer included, so Add is in sight without scrolling.
		section.current?.scrollIntoView({ block: "nearest" });
	}, []);

	function onKeyDown(event: KeyboardEvent<HTMLElement>) {
		// A menu opened from the panel sits outside it on the page and closes itself first.
		if (event.key !== "Escape" || event.defaultPrevented) return;
		if (!(event.target instanceof Node) || !section.current?.contains(event.target)) return;
		event.preventDefault();
		onClose();
	}

	return (
		<section
			ref={section}
			id={id}
			aria-labelledby={headingId}
			aria-describedby={descriptionId}
			onKeyDown={onKeyDown}
			className={cx(
				"flex min-w-0 flex-col overflow-y-auto wrap-anywhere rounded-island border border-line bg-island text-ink shadow-ledge",
				"lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] xl:col-span-2"
			)}>
			{children(heading)}
		</section>
	);
}

function PanelContent({
	mode,
	title,
	heading,
	description,
	picker,
	load,
	raw,
	removable,
	onRetry,
	onAdd,
	onClose,
	target
}: {
	mode: "inline" | "sheet";
	title: ReactNode;
	/** The panel's heading, where focus goes when the control that had it gives way. */
	heading: RefObject<HTMLHeadingElement | null>;
	description: ReactNode;
	picker: Picker;
	load: LibraryLoad;
	raw: RawDefinition;
	removable: (question: RawQuestion) => boolean;
	onRetry: () => void;
	onAdd: (added: Added) => void;
	onClose: () => void;
	target: "form" | "template";
}) {
	return (
		<>
			<div className="flex items-start justify-between gap-4 px-island-pad pt-5 pb-3">
				<div className="flex min-w-0 flex-col gap-1">
					{title}
					{description}
				</div>
				<IconButton icon="x" variant="plain" label="Close the library" onClick={onClose} />
			</div>
			{load.status === "done" ? (
				<PanelPicker
					mode={mode}
					load={load}
					picker={picker}
					raw={raw}
					removable={removable}
					onRetry={onRetry}
					onAdd={onAdd}
					onClose={onClose}
					target={target}
				/>
			) : load.status === "failed" ? (
				<ReadFailure
					target={target}
					failure={load.failure}
					onRetry={() => {
						onRetry();
						// Try again gives way to the loading state: focus stays in the panel, on its heading.
						heading.current?.focus({ preventScroll: true });
					}}
					onClose={onClose}
				/>
			) : (
				<div className="px-island-pad pb-6">
					<ScreenState kind="loading" loadingLabel="Loading the library…" rows={5} headingLevel={3} />
				</div>
			)}
		</>
	);
}

function ReadFailure({
	failure,
	onRetry,
	onClose,
	target
}: {
	failure: Failure;
	onRetry: () => void;
	onClose: () => void;
	target: "form" | "template";
}) {
	const footer = (
		<div className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-island-pad py-4">
			<Button variant="outline" onClick={onClose}>
				Close
			</Button>
		</div>
	);
	if (!retryHelps(failure) || isNoAccess(failure) || failure.code === "not_found" || failure.code === "bad_request")
		return (
			<>
				<div className="px-island-pad pb-6">
					<ScreenState
						kind="no-access"
						headingLevel={3}
						title="Couldn't open the library."
						body={failure.message}
					/>
				</div>
				{footer}
			</>
		);
	return (
		<>
			<div className="px-island-pad pb-6">
				<ScreenState
					kind="error"
					headingLevel={3}
					title={failure.kind === "sign-in" ? "You were signed out." : "Couldn't load the library."}
					body={
						failure.kind === "sign-in"
							? `Your ${target === "template" ? "template" : "draft"} and its unsaved edits are still here. Open ${PRODUCT_NAME} in another tab, sign in, then try again here.`
							: failure.message
					}
					actions={
						<Button variant="outline" icon="rotate-cw" onClick={onRetry}>
							Try again
						</Button>
					}
				/>
			</div>
			{footer}
		</>
	);
}

function PanelPicker({
	mode,
	load,
	picker,
	raw,
	removable,
	onRetry,
	onAdd,
	onClose,
	target
}: {
	mode: "inline" | "sheet";
	/** The read: its rows, and whether their counts are being read again or could not be. */
	load: Extract<LibraryLoad, { status: "done" }>;
	picker: Picker;
	raw: RawDefinition;
	removable: (question: RawQuestion) => boolean;
	onRetry: () => void;
	onAdd: (added: Added) => void;
	onClose: () => void;
	target: "form" | "template";
}) {
	const id = useId();
	const { library } = load;
	// A template's library is the organization's: Universal and Organization variables only (6.2).
	const scope = target === "template" ? "organization" : "project";
	const { state, update } = picker;
	const search = useRef<HTMLInputElement>(null);
	const allLevels = useRef<HTMLButtonElement>(null);
	const [problem, setProblem] = useState<string | null>(null);
	// A refused tick leaves the box as it was, so nothing else tells a screen reader why. A tick that lands
	// needs no words here: the box says "checked" and the count line says how many are ticked.
	const [announcement, setAnnouncement] = useState("");
	const saying = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(saying.current), []);
	/** Says a refusal; the region is emptied first, so pressing the same refused box again is heard again. */
	function announce(text: string) {
		clearTimeout(saying.current);
		setAnnouncement("");
		saying.current = setTimeout(() => setAnnouncement(text), 100);
	}
	function quiet() {
		clearTimeout(saying.current);
		setAnnouncement("");
	}
	const sites = useMemo(() => sortedSites(library.sites), [library.sites]);
	const entries = useMemo(() => sortedEntries(library.variables, sites), [library.variables, sites]);
	const wording = useMemo<Wording>(() => ({ removable, sites, target }), [removable, sites, target]);
	const byId = useMemo(
		() => new Map<string, LibraryVariable>(library.variables.map(entry => [entry.variable.id, entry.variable])),
		[library]
	);
	// The draft can change while the panel is open beside it (a question moved or added), so every state
	// follows the draft as it is now.
	const draft = useMemo(() => draftContext(raw, { keepsRound: target !== "template" }), [raw, target]);
	const alone = useMemo(
		() =>
			alonePicks(
				draft,
				library.variables.map(entry => entry.variable),
				byId,
				saveProblem
			),
		[draft, library, byId]
	);
	const ticked = useMemo(() => tickedVariables(entries, state.ticked), [entries, state.ticked]);
	// A background refresh can remove a row while the panel stays open. Never submit a subset.
	const missing = ticked.length !== state.ticked.size;
	const states = useMemo(
		() => rowStates(draft, entries, alone, state.ticked, byId, saveProblem, wording),
		[draft, entries, alone, state.ticked, byId, wording]
	);
	const selection = useMemo(() => selectionOf(draft, ticked, byId, saveProblem), [draft, ticked, byId]);
	// A refused tick keeps its note only while the row still cannot join the ticked ones, in the words that
	// fit now: unticking what was in the way, or a change to the draft, takes the note away.
	const refusals = useMemo(() => {
		const notes = new Map<string, string>();
		for (const variableId of state.refused) {
			const variable = byId.get(variableId);
			if (!variable || state.ticked.has(variableId)) continue;
			const reason = tickRefusal(draft, ticked, variable, byId, saveProblem, wording);
			if (reason) notes.set(variableId, reason);
		}
		return notes;
	}, [state.refused, state.ticked, byId, draft, ticked, wording]);
	const chips = useMemo(() => levelChips(entries, sites, scope), [entries, sites, scope]);
	const deferredQuery = useDeferredValue(state.query);
	const shown = filterEntries(entries, { level: state.level, group: null, format: null, q: deferredQuery });
	const groups = groupedEntries(shown);

	function tick(variable: LibraryVariable, on: boolean) {
		setProblem(null);
		if (!on) {
			update(current => ({
				ticked: toggled(current.ticked, variable.id),
				refused: without(current.refused, variable.id)
			}));
			quiet();
			return;
		}
		const reason = tickRefusal(draft, ticked, variable, byId, saveProblem, wording);
		if (reason) {
			update(current => ({ refused: new Set(current.refused).add(variable.id) }));
			announce(`${variable.code} was not ticked. ${reason}`);
			return;
		}
		update(current => ({
			ticked: new Set(current.ticked).add(variable.id),
			refused: without(current.refused, variable.id)
		}));
		quiet();
	}

	function add() {
		if (missing) return;
		// The copy time is the moment of Add, and the draft is the one on screen now.
		const fresh = selectionOf(draft, ticked, byId, saveProblem, new Date().toISOString());
		if (!fresh) return;
		if (!fresh.ok) {
			setProblem(selectionProblem(fresh, ticked, raw, byId, wording));
			return;
		}
		onAdd(fresh);
	}

	const count = !missing && selection?.ok ? selection.questions.length : 0;
	const notes = !missing && selection?.ok ? footerNotes(selection, ticked, byId, wording) : [];
	const refusal = selection && !selection.ok ? selectionProblem(selection, ticked, raw, byId, wording) : null;
	const shownProblem = problem ?? refusal;

	let list: ReactNode;
	if (levelCount(entries, state.level) === 0) {
		const empty = emptyLevelText(state.level, scope, "elsewhere");
		list = (
			<ScreenState
				kind="empty"
				icon="book-open"
				headingLevel={3}
				title={empty.title}
				body={empty.body}
				actions={
					state.level === "all" ? undefined : (
						<Button
							variant="outline"
							onClick={() => {
								update(() => ({ level: "all" }));
								// This state gives way to the list; focus goes to the level now chosen.
								allLevels.current?.focus();
							}}>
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
				body="Change or clear the search to see more variables. What you ticked stays ticked."
				actions={
					<Button
						variant="ink"
						icon="x"
						onClick={() => {
							update(() => ({ query: "", level: "all" }));
							// This state gives way to the list; focus goes to the search, now empty.
							search.current?.focus();
						}}>
						Clear search
					</Button>
				}
			/>
		);
	} else {
		list = (
			<div className="flex flex-col">
				{groups.map(group => {
					const collapsed = state.collapsed.has(group.name);
					const listId = `${id}-group-${group.slug}`;
					return (
						<div key={group.name} className="border-b border-rule last:border-b-0">
							<h3 className="sticky top-0 z-10 bg-island">
								<button
									type="button"
									aria-expanded={!collapsed}
									aria-controls={listId}
									onClick={() =>
										update(current => ({ collapsed: toggled(current.collapsed, group.name) }))
									}
									className="flex min-h-11 w-full items-center gap-2 px-4 py-2 text-left font-semibold text-ink hover:bg-well">
									<Icon
										name={collapsed ? "chevron-right" : "chevron-down"}
										size={18}
										className="shrink-0"
									/>
									<span className="min-w-0">{group.name}</span>
									<span className="type-mono-data text-ink-2">{`(${group.entries.length})`}</span>
								</button>
							</h3>
							<ul id={listId} hidden={collapsed} aria-label={group.name} className="divide-y divide-rule">
								{group.entries.map(entry => (
									<Row
										key={entry.variable.id}
										idBase={id}
										entry={entry}
										sites={sites}
										byId={byId}
										load={load}
										state={states.get(entry.variable.id)}
										ticked={state.ticked.has(entry.variable.id)}
										refused={refusals.get(entry.variable.id) ?? null}
										expanded={state.expanded.has(entry.variable.id)}
										onRetry={onRetry}
										target={target}
										onTick={on => tick(entry.variable, on)}
										onExpand={() =>
											update(current => ({
												expanded: toggled(current.expanded, entry.variable.id)
											}))
										}
									/>
								))}
							</ul>
						</div>
					);
				})}
			</div>
		);
	}

	return (
		<>
			<div className="flex flex-col gap-3 px-island-pad pb-3">
				<Field label="Search variables" htmlFor={`${id}-search`}>
					<TextInput
						ref={search}
						id={`${id}-search`}
						type="search"
						leadingIcon="search"
						placeholder="Code, name, data column or answer option"
						value={state.query}
						maxLength={SEARCH_MAX}
						onChange={event => {
							const query = event.target.value;
							update(() => ({ query }));
						}}
						autoComplete="off"
						spellCheck={false}
					/>
				</Field>
				<LevelChips
					chips={chips}
					level={state.level}
					allLevels={allLevels}
					onLevel={level => update(() => ({ level }))}
				/>
				<p role="status" className="type-small text-ink-2">
					{`${shown.length} of ${entries.length} shown`}
					{state.ticked.size > 0 ? ` · ${state.ticked.size} ticked` : ""}
				</p>
			</div>
			<div
				role="region"
				aria-label="Variables"
				// The list scrolls inside the panel, so the search and Add stay in view; it takes focus for
				// scrolling by keyboard.
				tabIndex={0}
				className="relative min-h-40 flex-1 overflow-y-auto scroll-pt-12 border-y border-line">
				{list}
			</div>
			<p className="sr-only" role="status">
				{announcement}
			</p>
			<div className="flex flex-col gap-3 px-island-pad py-4">
				{missing && (
					<div role="alert">
						<p className="type-small text-attention">
							Some ticked variables are no longer in the library. Clear them to keep the remaining
							choices.
						</p>
						<Button
							variant="outline"
							onClick={() => {
								update(current => ({
									ticked: new Set([...current.ticked].filter(key => byId.has(key)))
								}));
								search.current?.focus();
							}}>
							Clear unavailable selections
						</Button>
					</div>
				)}
				{notes.length > 0 && (
					<ul aria-label="Also added" className="flex flex-col gap-1 type-small text-ink">
						{notes.map(note => (
							<li key={note}>{note}</li>
						))}
					</ul>
				)}
				{shownProblem && (
					<p className="flex items-start gap-2 type-small text-attention">
						<Icon name="circle-alert" size={16} className="mt-0.5 shrink-0" />
						<span>{shownProblem}</span>
					</p>
				)}
				<div className="flex flex-wrap items-center justify-end gap-3">
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button
						// One magenta action per screen: beside the editor that is Save draft, so the panel's Add is
						// ink; the sheet covers the editor, so there it is the screen's one primary action.
						variant={mode === "sheet" ? "primary" : "ink"}
						icon="plus"
						disabled={missing || !selection?.ok}
						disabledReason={
							missing
								? "Clear unavailable selections first."
								: selection === null
									? "Tick the variables to add first."
									: !selection.ok
										? "Untick a variable that cannot be added."
										: undefined
						}
						onClick={add}>
						{addLabel(count, target)}
					</Button>
				</div>
			</div>
		</>
	);
}

function LevelChips({
	chips,
	level,
	allLevels,
	onLevel
}: {
	chips: ReturnType<typeof levelChips>;
	level: LevelFilter;
	/** The "All" chip, where focus goes after "Show every level". */
	allLevels: RefObject<HTMLButtonElement | null>;
	onLevel: (level: LevelFilter) => void;
}) {
	const plain = chips.filter(chip => !chip.site);
	const sites = chips.filter(chip => chip.site);
	const site = sites.find(chip => chip.value === level);
	const chipClass = (chosen: boolean) =>
		cx(
			buttonClasses({ variant: chosen ? "ink" : "ghost", size: "sm" }),
			"shrink-0 border",
			chosen ? "border-ink" : "border-line bg-island"
		);
	return (
		<div role="group" aria-label="Level" className="flex flex-wrap gap-2">
			{plain.map(chip => {
				const chosen = chip.value === level;
				return (
					<button
						key={chip.value}
						ref={chip.value === "all" ? allLevels : undefined}
						type="button"
						aria-pressed={chosen}
						onClick={() => onLevel(chip.value)}
						className={chipClass(chosen)}>
						{chosen && <Icon name="check" size={16} />}
						<span className="whitespace-nowrap">{chip.label}</span>{" "}
						<span className={cx("type-mono-data", chosen ? "text-on-ink" : "text-ink-2")}>
							{chip.count}
						</span>
						<span className="sr-only">{chip.count === 1 ? " variable" : " variables"}</span>
					</button>
				);
			})}
			{sites.length > 0 && (
				<Menu>
					<MenuTrigger asChild>
						<button type="button" className={cx(chipClass(site !== undefined), "max-w-full")}>
							{site && <Icon name="check" size={16} />}
							<span className="min-w-0 truncate">{site ? `Site: ${site.label}` : "Sites"}</span>
							{site && (
								<span className="type-mono-data text-on-ink">
									{site.count}
									<span className="sr-only">{site.count === 1 ? " variable" : " variables"}</span>
								</span>
							)}
							<Icon name="chevron-down" size={16} />
						</button>
					</MenuTrigger>
					<MenuContent align="start">
						<MenuRadioGroup
							value={site?.value ?? ""}
							onValueChange={value => {
								const next = sites.find(chip => chip.value === value);
								if (next) onLevel(next.value);
							}}>
							{sites.map(chip => (
								<MenuRadioItem key={chip.value} value={chip.value}>
									<span className="flex items-baseline justify-between gap-4">
										<span>{chip.label}</span>
										<span className="type-mono-data text-ink-2">
											{chip.count}
											<span className="sr-only">
												{chip.count === 1 ? " variable" : " variables"}
											</span>
										</span>
									</span>
								</MenuRadioItem>
							))}
						</MenuRadioGroup>
					</MenuContent>
				</Menu>
			)}
		</div>
	);
}

function Row({
	idBase,
	entry,
	sites,
	byId,
	load,
	state,
	ticked,
	refused,
	expanded,
	onRetry,
	onTick,
	onExpand,
	target
}: {
	idBase: string;
	entry: LibraryEntry;
	sites: readonly LibrarySite[];
	byId: ReadonlyMap<string, LibraryVariable>;
	load: LibraryLoad;
	state: RowState | undefined;
	ticked: boolean;
	refused: string | null;
	expanded: boolean;
	onRetry: () => void;
	onTick: (on: boolean) => void;
	onExpand: () => void;
	target: "form" | "template";
}) {
	const { variable } = entry;
	const rowId = `${idBase}-row-${variable.id}`;
	const detailsId = `${rowId}-details`;
	const toggle = useRef<HTMLButtonElement>(null);
	const summary = (
		<span className="flex min-w-0 flex-col gap-0.5">
			<span className="flex flex-wrap items-baseline gap-x-3">
				<span className="type-mono-data text-ink">{variable.code}</span>
				<span className="font-semibold text-ink">{variable.settings.label}</span>
			</span>
			<span className="type-small text-ink-2">
				{formatLabel(variable.settings.kind)} · {levelLabel(variable, sites)}
			</span>
		</span>
	);
	const tickable = ticked || state?.kind === "available";
	const hadBox = useRef(tickable);
	useLayoutEffect(() => {
		// Unticking a row that could be ticked only while it was ticked takes its box away with focus on it:
		// focus stays in the row, on its Details.
		if (hadBox.current && !tickable && focusLost()) toggle.current?.focus();
		hadBox.current = tickable;
	}, [tickable]);
	const also = state?.kind === "available" ? alsoText(state) : null;
	const blocked = state?.kind === "blocked" ? state.reason : null;
	const note = refused
		? `Not ticked. It cannot join the variables you ticked: ${refused}`
		: ticked && blocked
			? `It can no longer be added: ${blocked}`
			: also;

	return (
		<li
			data-variable={variable.id}
			className={cx("flex flex-col gap-2 px-4 py-3", ticked && "bg-well selected-bar")}>
			<div className="flex items-start justify-between gap-3">
				{tickable ? (
					<Checkbox id={rowId} checked={ticked} onCheckedChange={onTick} description={note ?? undefined}>
						{summary}
					</Checkbox>
				) : (
					<div className="flex min-w-0 items-start gap-3">
						<span className="mt-0.5 flex size-5.5 shrink-0 items-center justify-center text-ink-2">
							<Icon name={state?.kind === "in-form" ? "check" : "minus"} size={18} />
						</span>
						<div className="flex min-w-0 flex-col gap-1">
							{summary}
							{state?.kind === "in-form" ? (
								<p className="type-small text-ink">
									<span className="font-semibold">
										{target === "template" ? "In this template" : "In this form"}
									</span>
									{target === "template"
										? ` · Position ${Number(state.number)}`
										: ` · Question ${state.number}`}
								</p>
							) : (
								<p className="type-small text-ink">
									<span className="font-semibold">Cannot be added. </span>
									{blocked ?? "It could not be checked."}
								</p>
							)}
						</div>
					</div>
				)}
				<button
					ref={toggle}
					type="button"
					aria-expanded={expanded}
					aria-controls={detailsId}
					onClick={onExpand}
					className="-my-1 inline-flex min-h-11 shrink-0 items-center gap-1 rounded-input px-2 type-small text-ink-2 hover:bg-well hover:text-ink">
					Details
					<span className="sr-only">{` for ${variable.code}`}</span>
					<Icon name={expanded ? "chevron-up" : "chevron-down"} size={16} />
				</button>
			</div>
			<div id={detailsId} hidden={!expanded} className="flex flex-col gap-3 pl-8.5">
				{expanded && (
					<>
						{/* Only a row that can be added becomes a question; the facts below name any row's data column. */}
						{state?.kind === "available" && (
							<p className="type-small text-ink">
								{target === "template"
									? `Joins the end of this template. A form started from the template copies it as question ${variable.settings.exportColumn} in the ${variable.section} section, as the library holds it then.`
									: `Becomes question ${variable.settings.exportColumn} in the ${variable.section} section, a copy of this wording and these settings. Later changes to the library do not change it.`}
							</p>
						)}
						<VariableDetails
							variable={variable}
							byId={byId}
							universalNote={false}
							labelWidth="max-content"
						/>
						<UsageLine
							count={entry.used_in_forms}
							load={load}
							onRetry={() => {
								onRetry();
								// Try again gives way to "Checking…": focus stays in the row, on its Details.
								toggle.current?.focus({ preventScroll: true });
							}}
						/>
					</>
				)}
			</div>
		</li>
	);
}
