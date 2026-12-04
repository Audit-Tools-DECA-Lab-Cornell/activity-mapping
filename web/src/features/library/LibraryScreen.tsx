"use client";

import { Fragment, type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { buttonClasses } from "@/components/contour/buttonClasses";
import { FactsList } from "@/components/contour/FactsList";
import { Field } from "@/components/contour/Field";
import { Icon } from "@/components/contour/Icon";
import { Island } from "@/components/contour/Island";
import { ScreenState } from "@/components/contour/ScreenState";
import { Select } from "@/components/contour/Select";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/contour/Table";
import { TextInput } from "@/components/contour/TextInput";
import { cx } from "@/lib/cx";

import {
	DEFAULT_VIEW,
	emptyLevelText,
	filterEntries,
	formatLabel,
	hasFilters,
	levelChips,
	levelCount,
	levelLabel,
	libraryGroups,
	libraryQuery,
	type LibraryScope,
	type LibraryView,
	optionGroups,
	parseLibraryView,
	SEARCH_MAX,
	sortedEntries,
	sortedSites,
	variableFacts
} from "./model";
import { FORMATS, type Library, type LibraryEntry, type LibrarySite, type LibraryVariable } from "./schema";

const SEARCH_DEBOUNCE_MS = 300;

export type LibraryScreenProps = {
	scope: LibraryScope;
	library: Library;
	/** The address's filters on the first render: "level=project&q=age". */
	search: string;
};

/**
 * The Library page's variables (LIBRARY-UI.md 4.2): level chips with counts, group and format filters,
 * a search, and the table. Everything loaded once; every filter runs here and is written to the address,
 * so a filtered view survives a reload and can be shared. Read-only: a row opens its settings in place.
 */
export function LibraryScreen({ scope, library, search }: LibraryScreenProps) {
	const sites = useMemo(() => sortedSites(library.sites), [library.sites]);
	const entries = useMemo(() => sortedEntries(library.variables, sites), [library.variables, sites]);
	const groups = useMemo(() => libraryGroups(entries), [entries]);
	const chips = useMemo(() => levelChips(entries, sites, scope), [entries, sites, scope]);
	const byId = useMemo(() => new Map(entries.map(({ variable }) => [variable.id, variable])), [entries]);

	const [view, setView] = useState<LibraryView>(() =>
		parseLibraryView(new URLSearchParams(search), { scope, sites, groups })
	);
	const [query, setQuery] = useState(view.q);
	const deferredQuery = useDeferredValue(query);
	const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
	const chipsRef = useRef<HTMLDivElement>(null);

	// The address follows the view: at once for a chip or a select, a moment after typing stops for the search.
	useEffect(() => {
		const timer = window.setTimeout(() => writeAddress({ ...view, q: query }), SEARCH_DEBOUNCE_MS);
		return () => window.clearTimeout(timer);
	}, [view, query]);

	function change(patch: Partial<Omit<LibraryView, "q">>) {
		const next = { ...view, ...patch };
		setView(next);
		writeAddress({ ...next, q: query });
	}

	function clearFilters() {
		setView(DEFAULT_VIEW);
		setQuery("");
		writeAddress(DEFAULT_VIEW);
		chipsRef.current?.querySelector("button")?.focus();
	}

	function toggle(id: string) {
		setOpen(previous => {
			const next = new Set(previous);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	}

	const shown = filterEntries(entries, { ...view, q: deferredQuery });
	const filtered = hasFilters({ ...view, q: query });
	const caption = scope === "project" ? "Variables this project can use" : "Variables this organization can use";

	let body: ReactNode;
	if (levelCount(entries, view.level) === 0) {
		const empty = emptyLevelText(view.level, scope);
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
			<VariableRows caption={caption} entries={shown} sites={sites} byId={byId} open={open} onToggle={toggle} />
		);
	}

	return (
		<Island flush divided={false} title="Variables">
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
							onChange={event => setQuery(event.target.value)}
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
function writeAddress(view: LibraryView) {
	const next = `${window.location.pathname}${libraryQuery(view)}${window.location.hash}`;
	if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`)
		window.history.replaceState(null, "", next);
}

type RowsProps = {
	caption: string;
	entries: readonly LibraryEntry[];
	sites: readonly LibrarySite[];
	byId: ReadonlyMap<string, LibraryVariable>;
	open: ReadonlySet<string>;
	onToggle: (id: string) => void;
};

/** The table, and below 640 px one card per variable. A variable's settings open under its row. */
function VariableRows({ caption, entries, sites, byId, open, onToggle }: RowsProps) {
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
						</tr>
					</THead>
					<TBody>
						{entries.map(({ variable }) => {
							const expanded = open.has(variable.id);
							const details = `library-row-${variable.id}`;
							return (
								<Fragment key={variable.id}>
									<Tr selected={expanded}>
										<Td mono nowrap>
											{variable.code}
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
									</Tr>
									<tr id={details} hidden={!expanded}>
										<td colSpan={5} className="border-t border-rule bg-ground px-island-pad py-5">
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
				{entries.map(({ variable }) => {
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
									{variable.code}
								</CardFact>
								<CardFact label="Group">{variable.group}</CardFact>
								<CardFact label="Format">{formatLabel(variable.settings.kind)}</CardFact>
								<CardFact label="Level">
									<LevelText variable={variable} sites={sites} />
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

/** The level in words; a Universal variable carries the lock, because no one can change it here. */
function LevelText({ variable, sites }: { variable: LibraryVariable; sites: readonly LibrarySite[] }) {
	const label = levelLabel(variable, sites);
	if (variable.level !== "universal") return <span>{label}</span>;
	return (
		<span className="inline-flex items-center gap-1.5">
			<Icon name="lock" size={16} className="shrink-0" />
			{label}
			<span className="sr-only">, read-only</span>
		</span>
	);
}

/** A variable's settings as facts, then its answer options with their codes. Nothing here can be changed. */
function VariableDetails({
	variable,
	byId
}: {
	variable: LibraryVariable;
	byId: ReadonlyMap<string, LibraryVariable>;
}) {
	const facts = variableFacts(variable, byId);
	const options = optionGroups(variable.settings);
	return (
		<div className="flex max-w-4xl flex-col gap-5">
			{variable.level === "universal" && (
				<p className="flex items-start gap-2 type-small text-ink-2">
					<Icon name="lock" size={16} className="mt-0.5 shrink-0" />
					Universal variables are the same for every organization and cannot be changed here.
				</p>
			)}
			<FactsList
				labelWidth="minmax(7rem, 11rem)"
				items={facts.map(fact => ({ label: fact.label, value: fact.value, mono: fact.mono }))}
			/>
			{options.map(group => (
				<div key={group.title ?? "options"} className="flex flex-col gap-2">
					<p className="type-mono-label text-ink-2">{group.title ?? "Answer options"}</p>
					<ul className="flex flex-col gap-1">
						{group.options.map(option => (
							<li key={option.code} className="flex flex-wrap items-baseline gap-x-3">
								<span className="type-body text-ink">{option.label}</span>
								<span className="type-mono-data text-ink-2">{option.code}</span>
							</li>
						))}
					</ul>
				</div>
			))}
		</div>
	);
}
