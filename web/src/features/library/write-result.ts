import {
	ApiError,
	errorCopy,
	type LibraryBlockers,
	type LibraryCodeConflict,
	type LibraryIssue,
	UNCONFIRMED_CHANGE_COPY,
	UNKNOWN_ERROR_COPY,
	wasRefused
} from "@/lib/api/errors";

import { LEVEL_LABEL, levelLabel } from "./model";
import { becauseOf } from "./panel";
import type { Level, Library, LibraryEntry, VariableDetail, VariableLink } from "./schema";

/**
 * What a library write answered, in the library's own words (BE-29, LIBRARY-UI.md 4.3 and 5.3). The shared
 * error copy speaks of drafts, map packages and files, and the shared failure drops the HTTP status and the
 * variables a refusal names, so the library pages read failures here instead. Pure and plain, so a client
 * screen and the unit tests import it, and every failure crosses the Server Action boundary as it is.
 *
 * | Answer                                   | Outcome       | The screen                                            |
 * | ---------------------------------------- | ------------- | ----------------------------------------------------- |
 * | 4xx with a readable refusal, or signed out | `refused`   | nothing changed: says why, keeps every input           |
 * | no answer, 5xx, or an answer it cannot read | `unconfirmed` | the change may have landed: reads back before it says |
 */

/** `read` is the variable or library read a screen sends again; its failures never speak of saving. */
export type LibraryOperation = "create" | "replace" | "delete" | "read";

export type LibraryWriteFailure = {
	readonly status: "failed";
	readonly outcome: "refused" | "unconfirmed";
	/** The answer's status; null when nothing answered or nothing was sent. */
	readonly httpStatus: number | null;
	readonly code: string;
	readonly message: string;
	/** A refused field's own words, keyed as the API names it: `items.0.code`, `group`, `section`. */
	readonly fields: Readonly<Record<string, string>>;
	/** What a refused create or change says is wrong, item by item (`itemOfPath`). */
	readonly issues: readonly LibraryIssue[];
	/** The variables that still need this one; null when the refusal names none this page can read. */
	readonly blockers: LibraryBlockers | null;
	/** The variable already holding a code on that level, for the code field. */
	readonly codeConflict: LibraryCodeConflict | null;
};

/** The 412 sentence for a change (LIBRARY-UI.md 4.3). The edits stay on screen; nothing is merged. */
export const STALE_COPY = "This variable changed since you opened it. Reload to see the latest.";
/** A variable this library no longer has: deleted, or never this scope's. */
export const GONE_COPY = "This variable is no longer in the library.";

const CODE_FIELD = "Start with a letter, then use letters, digits, - or _ (up to 100).";
const GROUP_FIELD = "Use 1 to 100 characters.";
const SECTION_FIELD = "Choose a form section.";

function nothingOf(op: LibraryOperation): string {
	if (op === "delete") return "Nothing was deleted.";
	return op === "read" ? "" : "Nothing was saved.";
}

/** "Nothing was saved. " then why, for a change; a read only says why. */
function said(op: LibraryOperation, why: string): string {
	const nothing = nothingOf(op);
	return nothing ? `${nothing} ${why}` : why;
}

/**
 * Whether Activity Maps answered no, so nothing changed. A sign-in failure was refused, or never sent. An
 * answer that could not be read is not a refusal: a proxy may have answered for a change that landed.
 */
function isRefusal(error: unknown): error is ApiError {
	if (!(error instanceof ApiError)) return false;
	if (error.kind === "sign-in") return true;
	return wasRefused(error) && error.code !== "unknown";
}

function failure(
	outcome: LibraryWriteFailure["outcome"],
	httpStatus: number | null,
	code: string,
	message: string
): LibraryWriteFailure {
	return {
		status: "failed",
		outcome,
		httpStatus,
		code,
		message,
		fields: {},
		issues: [],
		blockers: null,
		codeConflict: null
	};
}

/** A refusal made before anything was sent: "Nothing was saved. " then why, or only why for a read. */
export function refusedBefore(op: LibraryOperation, code: string, why: string): LibraryWriteFailure {
	return failure("refused", null, code, said(op, why));
}

/** What a 403 says to a change: the role this page was opened with no longer allows it. */
function noLongerText(op: LibraryOperation): string {
	if (op === "read") return errorCopy.role_required;
	return op === "create"
		? "You can no longer add variables to this library. Nothing was saved."
		: `You can no longer change this variable. ${nothingOf(op)}`;
}

/**
 * A change the person's role no longer allows, refused before it is sent: the page offered it only to those
 * the library lets change it, so the role changed since. It says what the API would have said.
 */
export function roleRefusal(op: LibraryOperation): LibraryWriteFailure {
	return failure("refused", null, "role_required", noLongerText(op));
}

/** A field's problem in the library's words; the API's own text is never shown. Null for a field no screen has. */
export function fieldText(id: string): string | null {
	const last = id.split(".").at(-1);
	if (last === "code") return CODE_FIELD;
	if (last === "group") return GROUP_FIELD;
	if (last === "section") return SECTION_FIELD;
	return null;
}

function fieldsOf(problems: Readonly<Record<string, string>>): Record<string, string> {
	const fields: Record<string, string> = {};
	for (const id of Object.keys(problems)) {
		const text = fieldText(id);
		if (text) fields[id] = text;
	}
	return fields;
}

/** Blockers a screen can name; a refusal naming none reads as if it named nothing. */
function namedBlockers(blockers: LibraryBlockers | null): LibraryBlockers | null {
	if (!blockers || blockers.variables.length === 0) return null;
	return { variables: blockers.variables.map(link => ({ ...link })), templates: [...blockers.templates] };
}

function refusalText(error: ApiError, op: LibraryOperation, blockers: LibraryBlockers | null, fields: object): string {
	if (op === "read") return error.message;
	if (error.kind === "sign-in") return said(op, error.message);
	switch (error.status) {
		case 403:
			return noLongerText(op);
		case 404:
			return op === "create"
				? "That site is no longer in this project. Nothing was saved. Choose another level."
				: GONE_COPY;
		case 409:
			if (error.code === "library_code_conflict") {
				const taken = error.libraryCodeConflict;
				return taken
					? `${taken.code} is already a code in the ${LEVEL_LABEL[taken.level]} library. Choose another code.`
					: "That code is already in the library. Choose another code.";
			}
			if (error.code === "library_dependency_conflict")
				return "This change would break another variable. Nothing was saved.";
			if (error.code === "library_in_use")
				return blockers
					? "Other variables still use this variable. Nothing was deleted."
					: "Other variables still use this variable, so it was not deleted. Reload to see which.";
			break;
		case 412:
			return op === "delete"
				? "This variable changed since you opened it. Nothing was deleted. Reload to see the latest."
				: STALE_COPY;
		case 413:
			return "Nothing was saved. This variable's settings are too long. Shorten its wording or answers.";
		case 422:
			if (error.code === "library_invalid") return said(op, errorCopy.library_invalid);
			if (error.code === "validation_failed")
				return Object.keys(fields).length > 0
					? said(op, "Check the highlighted fields.")
					: said(op, errorCopy.validation_failed);
			break;
		case 428:
			return said(op, "Reload this variable and try again.");
		case 429:
			return said(op, error.message);
	}
	return said(op, "Reload the page and try again.");
}

/**
 * A failed library request as its screen shows it. Pass what `apiRequestError` returned; anything else counts
 * as no answer. A refusal carries what it names (fields, issues, blockers, the taken code) so the screen can
 * put each where it belongs; an unconfirmed change carries nothing, since nothing is known.
 */
export function libraryFailure(error: unknown, op: LibraryOperation): LibraryWriteFailure {
	const httpStatus = error instanceof ApiError ? (error.status ?? null) : null;
	const code = error instanceof ApiError ? error.code : "unknown";
	if (!isRefusal(error)) {
		const message =
			op === "read" ? (error instanceof ApiError ? error.message : UNKNOWN_ERROR_COPY) : UNCONFIRMED_CHANGE_COPY;
		return failure("unconfirmed", httpStatus, code, message);
	}
	const fields = error.code === "validation_failed" ? fieldsOf(error.fields) : {};
	const blockers = namedBlockers(error.libraryBlockers);
	return {
		status: "failed",
		outcome: "refused",
		httpStatus,
		code,
		message: refusalText(error, op, blockers, fields),
		fields,
		issues: error.libraryIssues.map(issue => ({ ...issue, path: [...issue.path] })),
		blockers,
		codeConflict: error.libraryCodeConflict ? { ...error.libraryCodeConflict } : null
	};
}

/** Which item of a create an issue is about: `["items", 1, "settings", …]` is 1. Null for a change's own settings. */
export function itemOfPath(path: readonly (string | number)[]): number | null {
	return path[0] === "items" && typeof path[1] === "number" ? path[1] : null;
}

/**
 * How a sentence names each variable of a library read: its code, with its level when another variable in the
 * read has the same code ("Age1 (Universal)", "Age1 (Project)"), as the Library panel tells its rows apart.
 * Keyed by lowercase UUID; a refusal's UUID is never shown.
 */
export function libraryNames(library: Library | null): Map<string, string> {
	const entries = library?.variables ?? [];
	const names = new Map<string, string>();
	for (const { variable } of entries) {
		const repeated = entries.some(
			other => other.variable.id !== variable.id && other.variable.code === variable.code
		);
		names.set(
			variable.id.toLowerCase(),
			repeated ? `${variable.code} (${levelLabel(variable, library?.sites ?? [])})` : variable.code
		);
	}
	return names;
}

/** The value at an issue's path in what was sent, or undefined when the path leaves it. */
function sentAt(sent: unknown, path: readonly (string | number)[]): unknown {
	let node = sent;
	for (const key of path) {
		if (node === null || typeof node !== "object") return undefined;
		node = (node as Record<string | number, unknown>)[key];
	}
	return node;
}

/**
 * The parent and answer a refused rule names. A 422 names neither: its path ends at the rule's `question`,
 * so both are read from what was sent. A parent saved in the same request (`new:<client_key>`) is named by
 * the code sent for it; any other by the read on screen, never by its UUID.
 */
function ruleOf(
	issue: LibraryIssue,
	names: ReadonlyMap<string, string>,
	sent: unknown
): { parent: string | null; option: string | null } {
	const node = issue.path.at(-1) === "question" ? sentAt(sent, issue.path.slice(0, -1)) : undefined;
	const rule = node && typeof node === "object" ? (node as { question?: unknown; option?: unknown }) : {};
	const option = issue.option_code ?? (typeof rule.option === "string" ? rule.option : null);
	if (typeof rule.question !== "string") return { parent: null, option };
	const key = rule.question.startsWith("new:") ? rule.question.slice(4) : null;
	const items = sentAt(sent, ["items"]);
	const sibling = key && Array.isArray(items) ? items.find(item => item?.client_key === key) : undefined;
	const parent = typeof sibling?.code === "string" ? sibling.code : (names.get(rule.question.toLowerCase()) ?? null);
	return { parent, option };
}

/** "the data column Child_Age", or "the data columns A and B" when a dependent repeats more than one. */
function columnsText(columns: readonly string[]): string {
	if (columns.length === 0) return "a data column";
	if (columns.length === 1) return `the data column ${columns[0]}`;
	return `the data columns ${columns.slice(0, -1).join(", ")} and ${columns.at(-1)}`;
}

/** A variable and the parents it needs, recursively, must never share a data column (DB-23 `duplicate_column`). */
function sharedColumnText(who: string, columns: readonly string[]): string {
	return `${who} and the variables its display rule or answers need would share ${columnsText(columns)}.`;
}

/**
 * A dependent's problem (409 `library_dependency_conflict`): its issues name the variable the change would
 * break, never a parent, and carry no answer. Named only when the read on screen lists it.
 */
function dependentText(issue: LibraryIssue, names: ReadonlyMap<string, string>): string {
	const name = (issue.variable_ids ?? []).map(id => names.get(id.toLowerCase())).find(found => found) ?? null;
	const who = name ?? "Another variable";
	switch (issue.kind) {
		case "duplicate_column":
			return sharedColumnText(who, issue.data_column ? [issue.data_column] : []);
		case "option_missing":
			return `${who} needs an answer this change removes.`;
		case "reference_type":
			return `${who} would no longer fit this variable's answer format.`;
		default:
			return `${who} would no longer work with this change.`;
	}
}

/**
 * One refused item's problem in a sentence. "Its" is the item the screen shows it under (`itemOfPath`). A
 * problem in the answer options that follow another variable says so rather than blaming the display rule.
 * Pass `sent`, the body as sent (`{items}` for a create, `{group, section, settings}` for a change), so a
 * rule's parent and answer are named. An issue naming a variable is a dependency conflict's: that variable is
 * the one the change breaks, and the line is about it. A screen showing blockers says it with `blockerText`.
 */
export function issueText(issue: LibraryIssue, names: ReadonlyMap<string, string>, sent?: unknown): string {
	if (issue.variable_ids && issue.variable_ids.length > 0) return dependentText(issue, names);
	const { parent, option } = ruleOf(issue, names, sent);
	const options = issue.path.includes("dynamicFrom");
	const needs = options ? "Its answer options need" : "Its display rule needs";
	switch (issue.kind) {
		case "option_missing": {
			const answer = option ? `the answer “${option}”` : "an answer";
			return parent
				? `${needs} ${answer} on ${parent}, which the library's ${parent} does not have.`
				: `${needs} ${answer} that the variable it uses does not have.`;
		}
		case "reference_type": {
			const what = options ? "Its answer options do" : "Its display rule does";
			return parent
				? `${what} not fit ${parent}'s answer format.`
				: `${what} not fit the answer format of the variable it uses.`;
		}
		case "reference_scope":
			return options
				? "Its answer options can only follow variables on the same level or a higher one."
				: "Its display rule can only use variables on the same level or a higher one.";
		case "reference_unavailable":
			return options
				? "Its answer options follow a variable that is no longer in the library."
				: "Its display rule uses a variable that is no longer in the library.";
		case "reference_cycle":
			return "Two variables' display rules would depend on each other.";
		case "duplicate_variable":
			return "The two variables need different codes.";
		case "duplicate_column":
			return sharedColumnText("It", issue.data_column ? [issue.data_column] : []);
		default:
			return errorCopy.library_invalid;
	}
}

/** Where a blocker sentence is read: the library on screen, its project (null on the organization's page), and whose blockers. */
export type BlockerContext = {
	readonly library: Library | null;
	readonly projectId: string | null;
	/** The variable being changed or deleted. */
	readonly variableId: string;
	/** The refusal's issues (`failure.issues`), which say when a dependent would share a data column. */
	readonly issues?: readonly LibraryIssue[];
};

/**
 * One variable that still needs this one, and what to change first (LIBRARY-UI.md 4.3). The read on screen
 * says whether its display rule or its answer options need it; a variable it does not list is only named.
 * A dependent the refusal says would share a data column says that instead: it may need this variable only
 * through another one. A screen links the sentence to that variable's page only when the read lists it.
 */
export function blockerText(link: VariableLink, context: BlockerContext): string {
	const id = link.id.toLowerCase();
	const entry: LibraryEntry | undefined = context.library?.variables.find(
		candidate => candidate.variable.id.toLowerCase() === id
	);
	const name = entry ? (libraryNames(context.library).get(id) ?? link.code) : link.code;
	const shared = (context.issues ?? []).filter(
		issue => issue.kind === "duplicate_column" && issue.variable_ids?.some(named => named.toLowerCase() === id)
	);
	const columns = [...new Set(shared.flatMap(issue => (issue.data_column ? [issue.data_column] : [])))];
	const because = entry ? becauseOf(entry.variable, context.variableId.toLowerCase()) : null;
	const sentence =
		shared.length > 0
			? sharedColumnText(name, columns)
			: because === "rule" || because === "both"
				? `${name}'s display rule needs this variable. Change that rule first.`
				: because === "options"
					? `${name}'s answers follow this variable. Change ${name} first.`
					: `${name} uses this variable. Change ${name} first.`;
	return `${sentence}${elsewhereText(link, context.projectId)}`;
}

/**
 * Where a variable a refusal names lives, said after its sentence when it is outside the page's project: a
 * project page says "another project", the organization's page "one of this organization's projects". Empty
 * for a variable in this project, or one with no project (Organization).
 */
export function elsewhereText(link: VariableLink, projectId: string | null | undefined): string {
	if (!link.project_id || link.project_id.toLowerCase() === projectId?.toLowerCase()) return "";
	return projectId ? " It is in another project." : " It is in one of this organization's projects.";
}

/**
 * `libraryNames`, plus each variable a refusal names that the read on screen does not list, by the code the API
 * sent: a dependent in another project, or a Project variable seen from the organization's page.
 */
export function refusalNames(library: Library | null, links: readonly VariableLink[]): Map<string, string> {
	const names = libraryNames(library);
	for (const link of links) if (!names.has(link.id.toLowerCase())) names.set(link.id.toLowerCase(), link.code);
	return names;
}

type Replaced = { readonly group: string; readonly section: string; readonly settings: unknown };

/** JSON with object keys sorted and absent values dropped, so a stored copy compares equal to what was sent. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, entry: unknown) => {
		if (entry && typeof entry === "object" && !Array.isArray(entry))
			return Object.fromEntries(
				Object.entries(entry)
					.filter(([, inner]) => inner !== null && inner !== undefined)
					.sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
			);
		return entry;
	});
}

/**
 * Whether a change whose answer was lost is the one stored now, from the variable read back. `saved`: the
 * next revision holds exactly what was sent. `unchanged`: still the revision the page loaded, so it did not
 * land. `changed`: someone else's revision, which the page must not adopt as its own.
 */
export function landedReplace(
	sent: Replaced,
	loadedRevision: number,
	reread: VariableDetail
): "saved" | "unchanged" | "changed" {
	if (reread.revision === loadedRevision) return "unchanged";
	const stored = { group: reread.group, section: reread.section, settings: reread.settings };
	const same = canonical({ group: sent.group, section: sent.section, settings: sent.settings }) === canonical(stored);
	return reread.revision === loadedRevision + 1 && same ? "saved" : "changed";
}

/** What a create sent, as far as finding it again goes. */
export type CreateItem = {
	readonly client_key: string;
	readonly level: Exclude<Level, "universal">;
	readonly site_id?: string;
	readonly code: string;
};

/**
 * After a create whose answer was lost: the variable on each item's level (and site) with exactly its code,
 * if the library read again lists one. Only for the person to inspect: the same code proves nothing about
 * which request made it, so a screen never adopts one without being asked.
 */
export function createCandidates(
	library: Library,
	items: readonly CreateItem[]
): { readonly client_key: string; readonly entry: LibraryEntry | null }[] {
	return items.map(item => ({
		client_key: item.client_key,
		entry:
			library.variables.find(
				({ variable }) =>
					variable.level === item.level &&
					variable.code === item.code &&
					(item.level !== "site" || variable.site_id?.toLowerCase() === item.site_id?.toLowerCase())
			) ?? null
	}));
}
