"use client";

import { useSearchParams } from "next/navigation";
import { Fragment, type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { buttonClasses } from "@/components/contour/buttonClasses";
import { Field } from "@/components/contour/Field";
import { Icon } from "@/components/contour/Icon";
import { Island } from "@/components/contour/Island";
import { ScreenState } from "@/components/contour/ScreenState";
import { Select } from "@/components/contour/Select";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/contour/Table";
import { TextInput } from "@/components/contour/TextInput";
import { TextLink } from "@/components/contour/TextLink";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/labels";

import {
	DEFAULT_VIEW,
	emptyLevelText,
	filterEntries,
	formatLabel,
	hasFilters,
	levelChips,
	levelCount,
	libraryGroups,
	libraryQuery,
	type LibraryScope,
	type LibraryView,
	parseLibraryView,
	SEARCH_MAX,
	sortedEntries,
	sortedSites
} from "./model";
import { FORMATS, type Library, type LibraryEntry, type LibrarySite, type LibraryVariable } from "./schema";
import { LevelText, VariableDetails } from "./VariableDetails";

const SEARCH_DEBOUNCE_MS = 300;

export type LibraryScreenProps = {
	scope: LibraryScope;
	library: Library;
	/** A variable to open and show on the first render, from `?variable=<id>`; null for none. */
	opened?: string | null;
	/** Where each variable's own page lives: `…/library/variables`, to which the code links add its id. */
	variablesHref: string;
	/** This person is offered "New variable" here, so an empty level can say to create one. */
	canAdd?: boolean;
};

/**
 * The Library page's variables (LIBRARY-UI.md 4.2): level chips with counts, group and format filters,
 * a search, and the table. Everything loaded once; every filter runs here and is written to the address,
 * so a filtered view survives a reload and can be shared. A row's code opens the variable's own page; its
 * name opens its settings in place, as the `?variable=<id>` links made before that page existed expect.
 */
export function LibraryScreen({ scope, library, opened = null, variablesHref, canAdd = false }: LibraryScreenProps) {
	const sites = useMemo(() => sortedSites(library.sites), [library.sites]);
	const entries = useMemo(() => sortedEntries(library.variables, sites), [library.variables, sites]);
	const groups = useMemo(() => libraryGroups(entries), [entries]);
	const chips = useMemo(() => levelChips(entries, sites, scope), [entries, sites, scope]);
	const byId = useMemo(() => new Map(entries.map(({ variable }) => [variable.id, variable])), [entries]);

	// Read from the address, not passed by the page: Back shows the page as it was first sent, and the filters
	// written since are only in the address.
	const address = useSearchParams();
	const [view, setView] = useState<LibraryView>(() =>
		parseLibraryView(new URLSearchParams(address.toString()), { scope, sites, groups })
	);
	const [query, setQuery] = useState(view.q);
	const deferredQuery = useDeferredValue(query);
	const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(opened ? [opened] : []));
	// Only a source link owns an address target. Expanding unrelated rows leaves it intact.
	const [target, setTarget] = useState(opened);
	const chipsRef = useRef<HTMLDivElement>(null);

	// A link to one variable opens its row and takes focus to it: the table's row, or below 640 px its card.
	useEffect(() => {
		if (!opened) return;
		const toggles = document.querySelectorAll<HTMLElement>(
			`[aria-controls="library-row-${opened}"], [aria-controls="library-card-${opened}"]`
		);
		const shown = [...toggles].find(toggle => toggle.offsetParent !== null);
		shown?.focus({ preventScroll: true });
		shown?.scrollIntoView({ block: "center" });
	}, [opened]);

	// The address follows the view: at once for a chip or a select, a moment after typing stops for the search.
	// A link followed before then writes it first, whichever link it is: written later, it would replace the
	// address under the navigation and cancel it. Capture runs before the link's own handler.
	useEffect(() => {
		const settle = () => {
			stop();
			writeAddress({ ...view, q: query }, target);
		};
		const follow = (event: MouseEvent) => {
			if (event.target instanceof Element && event.target.closest("a[href]")) settle();
		};
		const timer = window.setTimeout(settle, SEARCH_DEBOUNCE_MS);
		document.addEventListener("click", follow, true);
		function stop() {
			window.clearTimeout(timer);
			document.removeEventListener("click", follow, true);
		}
		return stop;
	}, [view, query, target]);

	function change(patch: Partial<Omit<LibraryView, "q">>) {
		const next = { ...view, ...patch };
		setTarget(null);
		setView(next);
		writeAddress({ ...next, q: query });
	}

	function clearFilters() {
		setTarget(null);
		setView(DEFAULT_VIEW);
		setQuery("");
		writeAddress(DEFAULT_VIEW);
		chipsRef.current?.querySelector("button")?.focus();
	}

	function toggle(id: string) {
		if (id === target) {
			setTarget(null);
			writeAddress({ ...view, q: query });
		}
		setOpen(previous => {
			const next = new Set(previous);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	}

	const shown = filterEntries(entries, { ...view, q: deferredQuery }, groups);
	const filtered = hasFilters({ ...view, q: query });
	const caption = scope === "project" ? "Variables this project can use" : "Variables this organization can use";

	let body: ReactNode;
	if (levelCount(entries, view.level) === 0) {
		const empty = emptyLevelText(view.level, scope, canAdd);
		body = (
			<ScreenState
				kind="empty"
				icon="book-open"
				headingLevel={3}
				className="border-t border-rule"
				title={empty.title}
				body={empty.body}
				actions={
					view.level === "all" ? undefined : (
						<Button variant="outline" onClick={() => change({ level: "all" })}>
							Show every level
						</Button>
					)
				}
			/>
		);
	} else if (shown.length === 0) {
		body = (
			<ScreenState
				kind="filtered"
				icon="funnel"
				headingLevel={3}
				className="border-t border-rule"
				title="No variables match these filters"
				body="Change or clear the filters to see more variables. The library is unchanged."
				actions={
					<Button variant="ink" icon="x" onClick={clearFilters}>
						Clear filters
					</Button>
				}
			/>
		);
	} else {
		body = (
			<VariableRows
				caption={caption}
				usedIn={scope === "project" ? "Used in this project" : "Used in this organization"}
				entries={shown}
				sites={sites}
				byId={byId}
				open={open}
				variablesHref={variablesHref}
				onToggle={toggle}
			/>
		);
	}

	return (
		<Island
			flush
			divided={false}
			title="Variables"
			footnote={`${scope === "project" ? "Used in this project" : "Used in this organization"} counts the forms whose saved versions hold a copy of the variable, among the forms you can open.`}>
			<div className="flex flex-col gap-4 px-island-pad pb-5">
				<div
					ref={chipsRef}
					role="group"
					aria-label="Level"
					className="-mx-island-pad flex gap-2 overflow-x-auto px-island-pad py-1">
					{chips.map(chip => {
						const chosen = chip.value === view.level;
						return (
							<button
								key={chip.value}
								type="button"
								aria-pressed={chosen}
								onClick={() => change({ level: chip.value })}
								className={cx(
									buttonClasses({ variant: chosen ? "ink" : "ghost", size: "sm" }),
									"shrink-0 border",
									chosen ? "border-ink" : "border-line bg-island"
								)}>
								{chosen && <Icon name="check" size={16} />}
								{chip.site && <span className="sr-only">Site: </span>}
								<span className="whitespace-nowrap">{chip.label}</span>{" "}
								<span className={cx("type-mono-data", chosen ? "text-on-ink" : "text-ink-2")}>
									{chip.count}
								</span>
								<span className="sr-only">{chip.count === 1 ? " variable" : " variables"}</span>
							</button>
						);
					})}
				</div>
				<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
					<Field label="Search variables" htmlFor="library-search" className="sm:col-span-2 xl:col-span-1">
						<TextInput
							id="library-search"
							type="search"
							leadingIcon="search"
							placeholder="Code, name, data column or answer option"
							value={query}
							maxLength={SEARCH_MAX}
							onChange={event => {
								setTarget(null);
								setQuery(event.target.value);
							}}
							data-shortcut-search=""
							aria-keyshortcuts="/"
							autoComplete="off"
							spellCheck={false}
						/>
					</Field>
					<Field label="Group" htmlFor="library-group">
						<Select
							id="library-group"
							value={view.group ?? ""}
							onChange={event => change({ group: event.target.value || null })}>
							<option value="">All groups</option>
							{groups.map(group => (
								<option key={group.slug} value={group.slug}>
									{group.name}
								</option>
							))}
						</Select>
					</Field>
					<Field label="Answer format" htmlFor="library-format">
						<Select
							id="library-format"
							value={view.format ?? ""}
							onChange={event =>
								change({ format: FORMATS.find(format => format === event.target.value) ?? null })
							}>
							<option value="">All formats</option>
							{FORMATS.map(format => (
								<option key={format} value={format}>
									{formatLabel(format)}
								</option>
							))}
						</Select>
					</Field>
				</div>
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					{filtered && (
						<Button variant="outline" size="sm" icon="x" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
					<p role="status" className="type-small text-ink-2">
						{`${shown.length} of ${entries.length} shown`}
					</p>
				</div>
			</div>
			{body}
		</Island>
	);
}

/** Replaces the address without a navigation: the list is already here, so nothing is read again. */
function writeAddress(view: LibraryView, target: string | null = null) {
	const next = `${window.location.pathname}${libraryQuery(view, target)}${window.location.hash}`;
	if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`)
		window.history.replaceState(null, "", next);
}

type RowsProps = {
	caption: string;
	/** The usage column's heading, naming its scope (LIBRARY-UI.md 4.2). */
	usedIn: string;
	entries: readonly LibraryEntry[];
	sites: readonly LibrarySite[];
	byId: ReadonlyMap<string, LibraryVariable>;
	open: ReadonlySet<string>;
	variablesHref: string;
	onToggle: (id: string) => void;
};

/** The table, and below 640 px one card per variable. A variable's settings open under its row. */
function VariableRows({ caption, usedIn, entries, sites, byId, open, variablesHref, onToggle }: RowsProps) {
	return (
		<>
			<div className="hidden border-t border-rule sm:block">
				<Table caption={caption}>
					<THead>
						<tr>
							<Th>Code</Th>
							<Th>Variable</Th>
							<Th>Group</Th>
							<Th>Format</Th>
							<Th>Level</Th>
							<Th>{usedIn}</Th>
						</tr>
					</THead>
					<TBody>
						{entries.map(({ variable, used_in_forms }) => {
							const expanded = open.has(variable.id);
							const details = `library-row-${variable.id}`;
							return (
								<Fragment key={variable.id}>
									<Tr selected={expanded}>
										<Td mono nowrap>
											<CodeLink href={`${variablesHref}/${variable.id}`} code={variable.code} />
										</Td>
										<Td>
											<Disclosure
												label={variable.settings.label}
												expanded={expanded}
												controls={details}
												onToggle={() => onToggle(variable.id)}
											/>
										</Td>
										<Td>{variable.group}</Td>
										<Td>{formatLabel(variable.settings.kind)}</Td>
										<Td>
											<LevelText variable={variable} sites={sites} />
										</Td>
										<Td mono nowrap>
											{plural(used_in_forms, "form")}
										</Td>
									</Tr>
									<tr id={details} hidden={!expanded}>
										<td colSpan={6} className="border-t border-rule bg-ground px-island-pad py-5">
											{expanded && <VariableDetails variable={variable} byId={byId} />}
										</td>
									</tr>
								</Fragment>
							);
						})}
					</TBody>
				</Table>
			</div>
			<ul aria-label={caption} className="divide-y divide-rule border-t border-rule sm:hidden">
				{entries.map(({ variable, used_in_forms }) => {
					const expanded = open.has(variable.id);
					const details = `library-card-${variable.id}`;
					return (
						<li
							key={variable.id}
							className={cx(
								"flex flex-col gap-3 px-island-pad py-4",
								expanded && "bg-well selected-bar"
							)}>
							<Disclosure
								label={variable.settings.label}
								expanded={expanded}
								controls={details}
								onToggle={() => onToggle(variable.id)}
							/>
							<dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-1">
								<CardFact label="Code" mono>
									<CodeLink href={`${variablesHref}/${variable.id}`} code={variable.code} />
								</CardFact>
								<CardFact label="Group">{variable.group}</CardFact>
								<CardFact label="Format">{formatLabel(variable.settings.kind)}</CardFact>
								<CardFact label="Level">
									<LevelText variable={variable} sites={sites} />
								</CardFact>
								<CardFact label={usedIn} mono>
									{plural(used_in_forms, "form")}
								</CardFact>
							</dl>
							<div id={details} hidden={!expanded}>
								{expanded && <VariableDetails variable={variable} byId={byId} />}
							</div>
						</li>
					);
				})}
			</ul>
		</>
	);
}

/** A variable's code, opening its own page. Two variables may share a code, so the link names its id. */
function CodeLink({ href, code }: { href: string; code: string }) {
	return (
		<TextLink tone="ink" href={href} className="type-mono-data">
			{code}
			<span className="sr-only">, open its page</span>
		</TextLink>
	);
}

function Disclosure({
	label,
	expanded,
	controls,
	onToggle
}: {
	label: string;
	expanded: boolean;
	controls: string;
	onToggle: () => void;
}) {
	return (
		<button
			type="button"
			aria-expanded={expanded}
			aria-controls={controls}
			onClick={onToggle}
			className="inline-flex min-h-11 items-center gap-2 text-left font-semibold text-ink hover:underline">
			<Icon name={expanded ? "chevron-down" : "chevron-right"} size={18} className="shrink-0" />
			<span>{label}</span>
		</button>
	);
}

function CardFact({ label, mono = false, children }: { label: string; mono?: boolean; children: ReactNode }) {
	return (
		<div className="col-span-2 grid grid-cols-subgrid items-baseline">
			<dt className="type-mono-label text-ink-2">{label}</dt>
			<dd className={cx("min-w-0 text-ink", mono ? "type-mono-data" : "type-body")}>{children}</dd>
		</div>
	);
}
