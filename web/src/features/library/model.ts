import { PRODUCT_NAME } from "@/lib/brand";

import { FORMAT_LABEL } from "../forms/model";
import {
	type Format,
	FORMATS,
	type Level,
	type LibraryCondition,
	type LibraryEntry,
	type LibrarySettings,
	type LibrarySite,
	type LibraryVariable
} from "./schema";

/**
 * The Library page's one view (LIBRARY-UI.md 4.2): which variables show, the filters in the address and
 * the words for each row. Pure, so the unit tests load it directly.
 *
 * The whole list loads once per visit and every filter runs in the browser:
 *
 * | Address                                  | Keeps                                                    |
 * | ---------------------------------------- | -------------------------------------------------------- |
 * | `level=universal\|organization\|project` | that level only (Project only on a project's page)        |
 * | `level=site-<site id>`                   | one of the project's sites, including one with none       |
 * | `group=<slug>`                           | one group, by the slug of its name (`libraryGroups`)       |
 * | `format=<kind>`                          | one answer format                                         |
 * | `q=<words>`                              | every word in the code, name, data column or option labels |
 */

export type LibraryScope = "project" | "organization";

export type LevelFilter = "all" | Exclude<Level, "site"> | `site-${string}`;

export type LibraryView = {
	readonly level: LevelFilter;
	/** A group's slug, as `libraryGroups` gives it. */
	readonly group: string | null;
	readonly format: Format | null;
	/** The search as typed. */
	readonly q: string;
};

export const DEFAULT_VIEW: LibraryView = { level: "all", group: null, format: null, q: "" };

/** The longest search kept in the address. */
export const SEARCH_MAX = 200;

export const LEVEL_LABEL: Record<Level, string> = {
	universal: "Universal",
	organization: "Organization",
	project: "Project",
	site: "Site"
};

const LEVEL_RANK: Record<Level, number> = { universal: 0, organization: 1, project: 2, site: 3 };

/** Answer formats in the form editor's own words. */
export function formatLabel(format: Format): string {
	return FORMAT_LABEL[format];
}

export function isFormat(value: string | null | undefined): value is Format {
	return (FORMATS as readonly string[]).includes(value ?? "");
}

/** Reads the address: `URLSearchParams`, or Next's `searchParams` object through `recordParams`. */
export type ParamsReader = { get(key: string): string | null | undefined };

export function recordParams(params: Readonly<Record<string, string | string[] | undefined>>): ParamsReader {
	return {
		get: key => {
			const value = params[key];
			return Array.isArray(value) ? value[0] : value;
		}
	};
}

const compare = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

/** The slug of a group's name, for the address: "Target Child Details" → "target-child-details". */
export function groupSlug(name: string): string {
	const slug = name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "group";
}

/** The project's sites by name; the API sends them by id. */
export function sortedSites(sites: readonly LibrarySite[]): LibrarySite[] {
	return [...sites].sort((a, b) => compare(a.name, b.name) || compare(a.code, b.code) || compare(a.id, b.id));
}

/**
 * Universal first, then Organization, Project and each site by name; within a level by code, so Age2
 * comes before Age10. Variables that share a code stay apart by their id.
 */
export function sortedEntries(entries: readonly LibraryEntry[], sites: readonly LibrarySite[]): LibraryEntry[] {
	const siteName = new Map(sites.map(site => [site.id, site.name]));
	return [...entries].sort((a, b) => {
		const left = a.variable;
		const right = b.variable;
		return (
			LEVEL_RANK[left.level] - LEVEL_RANK[right.level] ||
			compare(siteName.get(left.site_id ?? "") ?? "", siteName.get(right.site_id ?? "") ?? "") ||
			compare(left.code, right.code) ||
			compare(left.id, right.id)
		);
	});
}

export type LibraryGroup = { readonly slug: string; readonly name: string };

/**
 * Every group in the list, once per name, by name. A group is its name exactly: "Play Details" and
 * "Play-Details" are two groups even though their names give the same slug, so the later of the two by
 * name gets "play-details-2". The same names always give the same slugs, whatever order the list is in.
 */
export function libraryGroups(entries: readonly LibraryEntry[]): LibraryGroup[] {
	const names = [...new Set(entries.map(({ variable }) => variable.group))].sort(
		(a, b) => compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
	);
	const taken = new Set<string>();
	return names.map(name => {
		const base = groupSlug(name);
		let slug = base;
		for (let next = 2; taken.has(slug); next += 1) slug = `${base}-${next}`;
		taken.add(slug);
		return { slug, name };
	});
}

export type ViewContext = {
	readonly scope: LibraryScope;
	readonly sites: readonly LibrarySite[];
	readonly groups: readonly LibraryGroup[];
};

/** The view in the address. Anything this page cannot show is left out rather than shown as nothing. */
export function parseLibraryView(params: ParamsReader, context: ViewContext): LibraryView {
	const level = params.get("level") ?? "";
	const group = params.get("group") ?? "";
	const format = params.get("format");
	return {
		level: levelOrAll(level, context),
		group: context.groups.some(candidate => candidate.slug === group) ? group : null,
		format: isFormat(format) ? format : null,
		q: (params.get("q") ?? "").trim().slice(0, SEARCH_MAX)
	};
}

function levelOrAll(level: string, { scope, sites }: ViewContext): LevelFilter {
	if (level === "universal" || level === "organization") return level;
	if (scope !== "project") return "all";
	if (level === "project") return level;
	if (level.startsWith("site-") && sites.some(site => `site-${site.id}` === level)) return level as LevelFilter;
	return "all";
}

/** The address of a view: "?level=project&q=age", or "" for everything. */
export function libraryQuery(view: LibraryView): string {
	const params = new URLSearchParams();
	if (view.level !== "all") params.set("level", view.level);
	if (view.group) params.set("group", view.group);
	if (view.format) params.set("format", view.format);
	const q = view.q.trim().slice(0, SEARCH_MAX);
	if (q) params.set("q", q);
	const query = params.toString();
	return query ? `?${query}` : "";
}

export function hasFilters(view: LibraryView): boolean {
	return view.level !== "all" || view.group !== null || view.format !== null || view.q.trim() !== "";
}

export function siteOfLevel(level: LevelFilter, sites: readonly LibrarySite[]): LibrarySite | null {
	if (!level.startsWith("site-")) return null;
	return sites.find(site => `site-${site.id}` === level) ?? null;
}

function inLevel(variable: LibraryVariable, level: LevelFilter): boolean {
	if (level === "all") return true;
	if (level.startsWith("site-")) return variable.level === "site" && `site-${variable.site_id}` === level;
	return variable.level === level;
}

export type LevelChip = {
	readonly value: LevelFilter;
	readonly label: string;
	readonly count: number;
	/** Set on a site's chip. */
	readonly site?: LibrarySite;
};

/**
 * One chip per level with its count: All, Universal and Organization, then on a project's page Project
 * and one per site, sites without variables included.
 */
export function levelChips(
	entries: readonly LibraryEntry[],
	sites: readonly LibrarySite[],
	scope: LibraryScope
): LevelChip[] {
	const count = (level: LevelFilter) => entries.filter(entry => inLevel(entry.variable, level)).length;
	const chips: LevelChip[] = [
		{ value: "all", label: "All", count: entries.length },
		{ value: "universal", label: LEVEL_LABEL.universal, count: count("universal") },
		{ value: "organization", label: LEVEL_LABEL.organization, count: count("organization") }
	];
	if (scope === "project") {
		chips.push({ value: "project", label: LEVEL_LABEL.project, count: count("project") });
		for (const site of sortedSites(sites)) {
			const value: LevelFilter = `site-${site.id}`;
			chips.push({ value, label: site.name, count: count(value), site });
		}
	}
	return chips;
}

/** Folds case and accents, so "cafe" finds "Café". */
function fold(text: string): string {
	return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

export function searchWords(q: string): string[] {
	return fold(q.slice(0, SEARCH_MAX)).split(/\s+/).filter(Boolean);
}

const haystacks = new WeakMap<LibraryVariable, string>();

/** What the search reads: the code, the name, the data column and every option label. */
function haystack(variable: LibraryVariable): string {
	const known = haystacks.get(variable);
	if (known !== undefined) return known;
	const { settings } = variable;
	const options = [
		...(settings.options ?? []),
		...Object.values(settings.dynamicFrom?.sets ?? {}).flatMap(set => set.options)
	].map(option => option.label);
	const text = fold([variable.code, settings.label, settings.exportColumn, ...options].join("\n"));
	haystacks.set(variable, text);
	return text;
}

export function matchesSearch(variable: LibraryVariable, words: readonly string[]): boolean {
	if (words.length === 0) return true;
	const text = haystack(variable);
	return words.every(word => text.includes(word));
}

/**
 * The entries the view keeps, in the order given. The view's group is found by its slug among `groups`, the
 * groups `libraryGroups` gives for these entries, and its variables by its exact name.
 */
export function filterEntries(
	entries: readonly LibraryEntry[],
	view: LibraryView,
	groups?: readonly LibraryGroup[]
): LibraryEntry[] {
	const words = searchWords(view.q);
	const group =
		view.group === null
			? null
			: ((groups ?? libraryGroups(entries)).find(candidate => candidate.slug === view.group)?.name ?? null);
	return entries.filter(
		({ variable }) =>
			inLevel(variable, view.level) &&
			(view.group === null || variable.group === group) &&
			(view.format === null || variable.settings.kind === view.format) &&
			matchesSearch(variable, words)
	);
}

/** The number of entries on the view's level, before the other filters. */
export function levelCount(entries: readonly LibraryEntry[], level: LevelFilter): number {
	return entries.filter(entry => inLevel(entry.variable, level)).length;
}

/** "Universal", "Project", or "Site · Fall Creek" for a site's variable. */
export function levelLabel(
	variable: Pick<LibraryVariable, "level" | "site_id">,
	sites: readonly LibrarySite[]
): string {
	if (variable.level !== "site") return LEVEL_LABEL[variable.level];
	const site = sites.find(candidate => candidate.id === variable.site_id);
	return site ? `Site · ${site.name}` : LEVEL_LABEL.site;
}

/**
 * How an empty level says a variable can be added: `here` on the Library page for someone who may add one (its
 * New variable button), `elsewhere` in the form editor's panel, which adds none itself, and `no` for someone
 * who may not add one, naming who may.
 */
export type Adding = "here" | "elsewhere" | "no";

function howToAdd(level: LevelFilter, scope: LibraryScope, adding: Adding): string {
	const organization = level === "organization" || (level === "all" && scope === "organization");
	if (adding === "no")
		return organization ? "Organization owners and admins can add them." : "Project managers can add them.";
	if (adding === "elsewhere")
		return organization
			? "Add one on the organization's Library page."
			: "Add one on the Library page, or save a question from a form with Save to library.";
	return organization
		? "Add one with New variable."
		: "Add one with New variable, or save a question from a form with Save to library.";
}

/** What an empty level says (LIBRARY-UI.md 4.2), and how a variable is added to it. */
export function emptyLevelText(
	level: LevelFilter,
	scope: LibraryScope,
	adding: Adding = "no"
): { readonly title: string; readonly body: string } {
	if (level.startsWith("site-"))
		return { title: "No variables belong to this site", body: howToAdd(level, scope, adding) };
	switch (level) {
		case "project":
			return { title: "This project has no variables of its own", body: howToAdd(level, scope, adding) };
		case "organization":
			return { title: "This organization has no variables of its own", body: howToAdd(level, scope, adding) };
		case "universal":
			return {
				title: "No Universal variables yet",
				body: `Universal variables are the same for every organization and are added by ${PRODUCT_NAME}.`
			};
		default:
			return {
				title: "No variables yet",
				body: `${scope === "project" ? "This project" : "This organization"} can use no variables yet. ${howToAdd(level, scope, adding)}`
			};
	}
}

/** A display rule in words, naming the variables it needs by code: "Shown when PlayType1 is “Physical”". */
export function ruleText(condition: LibraryCondition, byId: ReadonlyMap<string, LibraryVariable>): string {
	return `Shown when ${conditionPhrase(condition, byId, false)}`;
}

/** A variable a rule names, as "PlayType1 (Primary Play Type 1)". */
export function variableName(id: string, byId: ReadonlyMap<string, LibraryVariable>): string {
	const variable = byId.get(id);
	return variable ? `${variable.code} (${variable.settings.label})` : "a variable this library does not list";
}

function optionLabel(variable: LibraryVariable | undefined, code: string): string {
	const options = [
		...(variable?.settings.options ?? []),
		...Object.values(variable?.settings.dynamicFrom?.sets ?? {}).flatMap(set => set.options)
	];
	return options.find(option => option.code === code)?.label ?? code;
}

function conditionPhrase(
	condition: LibraryCondition,
	byId: ReadonlyMap<string, LibraryVariable>,
	nested: boolean
): string {
	if (condition.kind === "all" || condition.kind === "any") {
		const parts = condition.of.map(part => conditionPhrase(part, byId, true));
		const joined = parts.join(condition.kind === "all" ? " and " : " or ");
		return nested && parts.length > 1 ? `(${joined})` : joined;
	}
	const name = variableName(condition.question, byId);
	if (condition.kind === "answered") return `${name} has an answer`;
	const verb = condition.kind === "equals" ? "is" : condition.kind === "notEquals" ? "is not" : "includes";
	return `${name} ${verb} “${optionLabel(byId.get(condition.question), condition.option)}”`;
}

export type VariableFact = { readonly label: string; readonly value: string; readonly mono?: boolean };

const DATE_MODE = { date: "A date", time: "A time", dateTime: "A date and time" } as const;
const DATE_FORMAT = { iso: "Year first", monthFirst: "Month first", dayFirst: "Day first" } as const;
const VALUE_SOURCE = {
	accountId: "The observer's account",
	observerCode: "The observer's code",
	captureTime: "The time the record is made"
} as const;

function range(min: number | null | undefined, max: number | null | undefined): string | null {
	if (min != null && max != null) return `${min} to ${max}`;
	if (min != null) return `At least ${min}`;
	if (max != null) return `At most ${max}`;
	return null;
}

/** A variable's settings as read-only facts, in the order the variable page will show them. */
export function variableFacts(variable: LibraryVariable, byId: ReadonlyMap<string, LibraryVariable>): VariableFact[] {
	const settings: LibrarySettings = variable.settings;
	const facts: VariableFact[] = [
		{ label: "Data column", value: settings.exportColumn || "None", mono: true },
		{ label: "Form section", value: variable.section },
		{ label: "Required", value: settings.required ? "Yes" : "No" }
	];
	const add = (label: string, value: string | null | undefined, mono = false) => {
		if (value) facts.push({ label, value, mono });
	};
	add("Instructions", settings.hint);
	if (settings.kind === "number") {
		add("Numbers", settings.numberMode === "decimal" ? "Decimals allowed" : "Whole numbers only");
		add("Range", range(settings.min, settings.max));
	}
	if (settings.kind === "text") {
		add("Longest answer", settings.maxLength != null ? `${settings.maxLength} characters` : null);
		add("Placeholder", settings.placeholder);
		add("Answer box", settings.rows != null ? `${settings.rows} ${settings.rows === 1 ? "line" : "lines"}` : null);
	}
	if (settings.kind === "dateTime" && settings.dateTime) {
		const { mode, dateFormat, timeFormat, timeZone } = settings.dateTime;
		add("Records", DATE_MODE[mode]);
		if (mode !== "time") add("Date order", DATE_FORMAT[dateFormat ?? "iso"]);
		if (mode !== "date") add("Clock", (timeFormat ?? "24h") === "24h" ? "24-hour" : "12-hour");
		add("Time zone", timeZone);
	}
	if ((settings.kind === "one" || settings.kind === "many") && settings.columns != null && settings.columns > 1)
		add("Option columns", String(settings.columns));
	if (settings.dependsOn) add("Display rule", ruleText(settings.dependsOn, byId));
	if (settings.dynamicFrom)
		add("Options follow", `The answer to ${variableName(settings.dynamicFrom.question, byId)}`);
	if (settings.valueSource && settings.valueSource !== "manual")
		add("Filled in from", VALUE_SOURCE[settings.valueSource]);
	if (settings.role === "observer") add("Role", "Records who observed");
	add("Note when shown", settings.openedBy);
	add("Protocol note", settings.protocolFlag);
	add("Options pending", settings.optionsPending);
	add("Source", settings.source);
	return facts;
}

export type OptionGroup = {
	/** Null for the variable's own options; a set's label when the options follow an earlier answer. */
	readonly title: string | null;
	readonly options: readonly { readonly code: string; readonly label: string }[];
};

/** The answer options to list, with their codes: the variable's own, then each set a parent answer chooses. */
export function optionGroups(settings: LibrarySettings): OptionGroup[] {
	const groups: OptionGroup[] = [];
	if (settings.options && settings.options.length > 0) groups.push({ title: null, options: settings.options });
	for (const set of Object.values(settings.dynamicFrom?.sets ?? {}))
		groups.push({ title: `When the earlier answer is “${set.label}”`, options: set.options });
	return groups;
}
