import { ADDED_SOURCE, type RawQuestion, STARTER_OPTIONS } from "@/features/forms/raw";
import type { LibraryIssue } from "@/lib/api/errors";
import { PRODUCT_NAME } from "@/lib/brand";
import type { Condition } from "@/lib/forms";

import { LEVEL_LABEL, type LibraryScope } from "./model";
import { conditionParents, libraryCopy, parentsOf } from "./pick";
import type { LibraryRefusal } from "./refusals";
import type { Level, LibrarySite, LibraryVariable, Section, TemplateLink, VariableLink } from "./schema";

/**
 * Writing a variable (LIBRARY-UI.md 4.1, 4.3; contract "Shapes" and "Endpoints"): what a new or changed variable
 * holds while it is edited, which levels a person may write and which variables a display rule may name, the
 * exact bodies the library's create and replace take, the checks made before sending, and the library's
 * refusals in words. Pure, so the unit tests load it directly.
 *
 * A variable is edited as a question with three more fields (code, group, form section), so the form editor's
 * own pieces edit it. In the editor its question's ID is the variable's UUID, and its display rule names other
 * variables by UUID, exactly as the library stores them; nothing is translated until a form copies it.
 */

/** The ID a variable has in the editor before the library has given it one. */
export const NEW_VARIABLE = "new:variable";

export type WritableLevel = Exclude<Level, "universal">;

export type VariableDraft = {
	/** Unique within its own library; fixed after the first save. */
	readonly code: string;
	readonly group: string;
	readonly section: Section;
	readonly level: WritableLevel;
	/** The site of a Site variable; null for every other level. */
	readonly siteId: string | null;
	/** The settings as the form editor edits a question: `id` is the variable's UUID, or `NEW_VARIABLE`. */
	readonly question: RawQuestion;
};

/* ── Limits (contract "Shapes") ───────────────────────────────────────────── */

export const CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
export const LIMITS = { code: 100, group: 100, label: 200, column: 100, source: 2000, hint: 2000 } as const;

/* ── Levels ───────────────────────────────────────────────────────────────── */

const RANK: Record<Level, number> = { universal: 0, organization: 1, project: 2, site: 3 };

/** A variable's place in the library tree: its level and, for a Site variable, its site. */
export type Owner = { readonly level: Level; readonly site_id?: string | null };

/**
 * Whether a variable on `owner`'s level may name `parent` in its display rule or answer options (contract
 * "Identity and permissions"): the same level or a higher one, in the same lineage. Universal names Universal
 * only; a Site variable may name its own site's variables but never another site's. The library read already
 * holds only this organization's and this project's variables, so ownership above the site needs no check.
 */
export function mayName(owner: Owner, parent: Owner): boolean {
	if (RANK[parent.level] > RANK[owner.level]) return false;
	if (parent.level === "site") return owner.level === "site" && parent.site_id === owner.site_id;
	return true;
}

/** Whether `start` reaches `target` through display rules and answer options: naming it would close a circle. */
function reaches(start: LibraryVariable, target: string, byId: ReadonlyMap<string, LibraryVariable>): boolean {
	const seen = new Set<string>();
	const stack = [start];
	while (stack.length > 0) {
		const current = stack.pop()!;
		if (current.id === target) return true;
		if (seen.has(current.id)) continue;
		seen.add(current.id);
		for (const id of parentsOf(current)) {
			const next = byId.get(id);
			if (next) stack.push(next);
		}
	}
	return false;
}

/**
 * The variables a display rule of this variable may name, by code: same level or higher (`mayName`), never
 * itself, and never one whose own rules already need this variable, which would close a circle.
 */
export function ruleCandidates(
	owner: Owner & { readonly id: string },
	variables: readonly LibraryVariable[],
	byId: ReadonlyMap<string, LibraryVariable>
): LibraryVariable[] {
	return variables
		.filter(candidate => candidate.id !== owner.id && mayName(owner, candidate))
		.filter(candidate => owner.id === NEW_VARIABLE || !reaches(candidate, owner.id, byId))
		.sort(
			(a, b) =>
				RANK[a.level] - RANK[b.level] ||
				a.code.localeCompare(b.code, "en", { numeric: true }) ||
				a.id.localeCompare(b.id)
		);
}

/** Each candidate as the question the condition editor lists: its UUID as the ID, its code before its wording. */
export function asRuleQuestions(candidates: readonly LibraryVariable[]): RawQuestion[] {
	return candidates.map(candidate => ({
		...libraryCopy(candidate, "2000-01-01T00:00:00Z"),
		id: candidate.id,
		label: `${candidate.code} · ${candidate.settings.label}`,
		librarySource: undefined
	}));
}

/** Variables a draft's rules name that it may not: a lower level, another site, or one no longer listed. */
export function namingProblems(
	draft: Pick<VariableDraft, "level" | "siteId" | "question">,
	byId: ReadonlyMap<string, LibraryVariable>
): string[] {
	const owner: Owner = { level: draft.level, site_id: draft.siteId };
	const named = [
		...(draft.question.dependsOn ? conditionParents(draft.question.dependsOn) : []),
		...(draft.question.dynamicFrom ? [draft.question.dynamicFrom.question] : [])
	];
	const problems: string[] = [];
	for (const id of new Set(named)) {
		const parent = byId.get(id);
		if (!parent)
			problems.push("Its display rule names a variable that is no longer in the library. Choose another.");
		else if (!mayName(owner, parent))
			problems.push(
				`${parent.code} is a ${LEVEL_LABEL[parent.level]} variable. A ${LEVEL_LABEL[draft.level]} variable's rule may name only variables on its own level or a higher one.`
			);
	}
	return problems;
}

export type LevelChoice = {
	readonly level: WritableLevel;
	readonly siteId: string | null;
	/** "Project", "Organization", "Site · Fall Creek". */
	readonly label: string;
	/** The `?level=` filter value the Library page uses for it, to preselect the level a manager came from. */
	readonly filter: string;
};

/**
 * The levels a person may add a variable to here (L10, 5.3): on a project's page Project and each of its sites,
 * and Organization only for the organization's owners and admins; on the organization's page Organization only.
 * Universal is never offered.
 */
export function levelChoices(
	scope: LibraryScope,
	{ projectManager, orgManager }: { readonly projectManager: boolean; readonly orgManager: boolean },
	sites: readonly LibrarySite[]
): LevelChoice[] {
	const organization: LevelChoice = {
		level: "organization",
		siteId: null,
		label: LEVEL_LABEL.organization,
		filter: "organization"
	};
	if (scope === "organization") return orgManager ? [organization] : [];
	if (!projectManager && !orgManager) return [];
	return [
		{ level: "project", siteId: null, label: LEVEL_LABEL.project, filter: "project" },
		...sites.map(site => ({
			level: "site" as const,
			siteId: site.id,
			label: `Site · ${site.name}`,
			filter: `site-${site.id}`
		})),
		...(orgManager ? [organization] : [])
	];
}

/** The choice to start on: the level of the filter the manager came from, else the first offered. */
export function preselected(choices: readonly LevelChoice[], filter: string | null): LevelChoice | null {
	return choices.find(choice => choice.filter === filter) ?? choices[0] ?? null;
}

/* ── Drafts ───────────────────────────────────────────────────────────────── */

/** A saved variable as the editor holds it: the library's settings, with its UUID as the question's ID. */
export function draftOf(variable: LibraryVariable): VariableDraft {
	const copy = libraryCopy(variable, "2000-01-01T00:00:00Z");
	const { librarySource, ...question } = copy;
	void librarySource;
	return {
		code: variable.code,
		group: variable.group,
		section: variable.section,
		level: variable.level === "universal" ? "organization" : variable.level,
		siteId: variable.site_id ?? null,
		question: { ...question, id: variable.id }
	};
}

/** A new variable: a yes or no question, as most added questions start, on the chosen level. */
export function blankDraft(choice: Pick<LevelChoice, "level" | "siteId">, section: Section = "Record"): VariableDraft {
	return {
		code: "",
		group: "",
		section,
		level: choice.level,
		siteId: choice.siteId,
		question: {
			id: NEW_VARIABLE,
			code: "",
			exportColumn: "",
			act: section,
			label: "",
			kind: "one",
			options: [...STARTER_OPTIONS],
			columns: 2,
			source: ADDED_SOURCE
		}
	};
}

/** Order-free comparison, so moving a key is not an edit. */
function same(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
	if (Array.isArray(left) !== Array.isArray(right)) return false;
	if (Array.isArray(left))
		return (
			left.length === (right as unknown[]).length &&
			left.every((value, index) => same(value, (right as unknown[])[index]))
		);
	const a = Object.entries(left).filter(([, value]) => value !== undefined);
	const b = Object.entries(right).filter(([, value]) => value !== undefined);
	return a.length === b.length && a.every(([key, value]) => same(value, (right as Record<string, unknown>)[key]));
}

/** Whether the editor holds anything the library does not: the leave-page dialog asks only then. */
export function hasChanges(saved: VariableDraft, current: VariableDraft): boolean {
	return !same(saved, current);
}

/** What the leave-page dialog asks, and what its way out is called. */
export type LeaveQuestion = { readonly title: string; readonly description: string; readonly leave: string };

/**
 * What leaving the editor loses, as far as is known. Only a save that was answered says what the library holds, so
 * while one is on its way, or was never confirmed, the dialog does not say that nothing was saved.
 */
export function leaveQuestion(now: {
	/** Not in the library yet, as far as the page knows. */
	readonly isNew: boolean;
	/** A save has been sent and not answered. */
	readonly saving: boolean;
	/** The answer to a save made here was lost, and the library could not settle it. */
	readonly unsure: boolean;
}): LeaveQuestion {
	if (now.unsure || now.saving) {
		const maybe = now.unsure
			? `${PRODUCT_NAME} has not confirmed ${now.saving ? "the" : "your last"} save, so the library may or may not have ${now.isNew ? "this variable" : "your changes"}.`
			: `Your save is still on its way, and may go through after you leave.`;
		const since = now.isNew ? "What you typed since is lost." : "What you changed since is lost.";
		const next = now.isNew ? "Check the library before you add this variable again." : "";
		return {
			title: "Leave this page?",
			description: [maybe, since, next].filter(Boolean).join(" "),
			leave: "Leave this page"
		};
	}
	return {
		title: "Leave without saving?",
		description: now.isNew
			? "This variable is not saved. If you leave, what you typed is lost and nothing is added to the library."
			: "This variable has changes that are not saved. If you leave, they are lost and the library keeps the variable as it was.",
		leave: "Leave without saving"
	};
}

/* ── Bodies (contract "Endpoints") ────────────────────────────────────────── */

const SETTING_KEYS = [
	"label",
	"exportColumn",
	"kind",
	"source",
	"hint",
	"role",
	"numberMode",
	"valueSource",
	"dateTime",
	"options",
	"columns",
	"required",
	"dependsOn",
	"openedBy",
	"dynamicFrom",
	"placeholder",
	"rows",
	"maxLength",
	"min",
	"max",
	"protocolFlag",
	"optionsPending"
] as const;

/**
 * The canonical settings the library stores: the question without `id`, `code`, `act` or `librarySource`, and
 * with an absent or empty optional setting left out rather than sent as null. Text is sent as typed apart from
 * the surrounding spaces of the label, data column, hint and source.
 */
export function settingsOf(question: RawQuestion): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	for (const key of SETTING_KEYS) {
		let value = (question as Record<string, unknown>)[key];
		if (typeof value === "string" && ["label", "exportColumn", "hint", "source"].includes(key))
			value = value.trim();
		if (value === undefined || value === null || value === "") continue;
		if (Array.isArray(value) && value.length === 0 && key === "options") continue;
		body[key] = value;
	}
	// Options that follow an earlier answer write to the variable's one data column (contract "Shapes").
	const dynamic = body.dynamicFrom as RawQuestion["dynamicFrom"] | undefined;
	if (dynamic && typeof body.exportColumn === "string")
		body.dynamicFrom = {
			...dynamic,
			sets: Object.fromEntries(
				Object.entries(dynamic.sets).map(([key, set]) => [
					key,
					{ ...set, exportColumn: body.exportColumn as string }
				])
			)
		};
	return body;
}

/** `PUT {P|O}/variables/{id}`: the whole variable, never a patch. Code, level and site are not sent; they cannot change. */
export function replaceBody(draft: VariableDraft): {
	group: string;
	section: Section;
	settings: Record<string, unknown>;
} {
	return {
		group: draft.group.trim(),
		section: draft.section,
		settings: settingsOf({ ...draft.question, act: draft.section })
	};
}

/** One item of a create request, as the contract names its fields. Site variables alone carry `site_id`. */
export type CreateItem = {
	readonly client_key: string;
	readonly level: WritableLevel;
	readonly site_id?: string;
	readonly code: string;
	readonly group: string;
	readonly section: Section;
	readonly settings: Record<string, unknown>;
};

/**
 * One item of `POST {P|O}/variables`. A rule that names a variable created in the same request names it as
 * `new:<client_key>` (contract "Endpoints"); `renames` maps the editor's temporary IDs to those markers.
 */
export function createItem(
	draft: VariableDraft,
	clientKey: string,
	renames: ReadonlyMap<string, string> = new Map()
): CreateItem {
	const question = renames.size === 0 ? draft.question : renamed(draft.question, renames);
	return {
		client_key: clientKey,
		level: draft.level,
		...(draft.level === "site" && draft.siteId ? { site_id: draft.siteId } : {}),
		code: draft.code.trim(),
		group: draft.group.trim(),
		section: draft.section,
		settings: settingsOf({ ...question, act: draft.section })
	};
}

function renamedCondition(condition: Condition, renames: ReadonlyMap<string, string>): Condition {
	if (condition.kind === "all" || condition.kind === "any")
		return { ...condition, of: condition.of.map(part => renamedCondition(part, renames)) };
	return { ...condition, question: renames.get(condition.question) ?? condition.question };
}

function renamed(question: RawQuestion, renames: ReadonlyMap<string, string>): RawQuestion {
	return {
		...question,
		...(question.dependsOn ? { dependsOn: renamedCondition(question.dependsOn, renames) } : {}),
		...(question.dynamicFrom
			? {
					dynamicFrom: {
						...question.dynamicFrom,
						question: renames.get(question.dynamicFrom.question) ?? question.dynamicFrom.question
					}
				}
			: {})
	};
}

/* ── Checks before sending ────────────────────────────────────────────────── */

export type DraftProblems = Partial<Record<"code" | "group" | "label" | "column" | "settings", string>>;

/**
 * What stops a save before anything is sent, by field. `taken` are the codes already used in the library the
 * draft goes to (the same level, and for a Site variable the same site). The library checks everything again.
 * Label and data column are the editor's own fields, so `problemOf` is asked only about options and bounds.
 */
export function draftProblems(
	draft: VariableDraft,
	{
		isNew,
		taken,
		byId,
		problemOf = () => null
	}: {
		isNew: boolean;
		taken: ReadonlySet<string>;
		byId: ReadonlyMap<string, LibraryVariable>;
		/** The form editor's own check of a question's options and bounds (`saveProblem`), passed in by the screen. */
		problemOf?: (question: RawQuestion) => string | null;
	}
): DraftProblems {
	const problems: DraftProblems = {};
	const code = draft.code.trim();
	if (isNew) {
		if (code === "") problems.code = "Enter a code, such as Age1.";
		else if (!CODE_PATTERN.test(code))
			problems.code = "Start with a letter, then use up to 100 letters, numbers, dashes and underscores.";
		else if (taken.has(code)) problems.code = `This library already has a variable with the code ${code}.`;
	}
	const group = draft.group.trim();
	if (group === "") problems.group = "Choose a group or type a new one.";
	else if (group.length > LIMITS.group) problems.group = `Use ${LIMITS.group} characters or fewer.`;
	const label = draft.question.label.trim();
	if (label === "") problems.label = "Enter the question as observers read it.";
	else if (label.length > LIMITS.label) problems.label = `Use ${LIMITS.label} characters or fewer.`;
	const column = draft.question.exportColumn?.trim() ?? "";
	if (column === "") problems.column = "Enter the data column the answers go to.";
	else if (column.length > LIMITS.column) problems.column = `Use ${LIMITS.column} characters or fewer.`;
	const settings = problemOf(draft.question) ?? namingProblems(draft, byId)[0];
	if (settings) problems.settings = settings;
	return problems;
}

/** The codes of one library: the variables on this level and, for a Site variable, this site. */
export function takenCodes(
	variables: readonly LibraryVariable[],
	target: Pick<VariableDraft, "level" | "siteId">
): Set<string> {
	return new Set(
		variables
			.filter(
				variable =>
					variable.level === target.level && (target.level !== "site" || variable.site_id === target.siteId)
			)
			.map(variable => variable.code)
	);
}

/* ── Refusals in words (contract "Typed refusals") ────────────────────────── */

const ISSUE_COPY: Record<LibraryIssue["kind"], string> = {
	invalid_settings: "One of its settings is not accepted. Check the answer format and its options.",
	reference_unavailable: "Its display rule names a variable that is no longer in the library.",
	reference_scope: "A display rule may name only variables on the same level or a higher one.",
	reference_cycle: "Display rules cannot depend on each other in a circle.",
	reference_type: "A display rule asks for an answer its variable's format cannot give.",
	option_missing: "A display rule needs an answer that is no longer one of the options.",
	parent_missing: "A template would list a variable without the variable its rule needs.",
	parent_order: "A template would list a variable before the variable its rule needs.",
	duplicate_variable: "A variable would be listed twice.",
	duplicate_column: "Two variables would write the same data column.",
	immutable_field: "The code, level and site cannot change after the first save."
};

export type SaveRefusal = {
	/** "Nothing was saved." and why, in one or two sentences. */
	readonly message: string;
	/** A problem to show beside a field: the code, for a taken code. */
	readonly fields: DraftProblems;
	/** The variables and templates a refusal names, to list under the message. */
	readonly variables: readonly VariableLink[];
	readonly templates: readonly TemplateLink[];
};

/** A save refused because of a form template that lists the variable (contract "Typed refusals", `template_id`). */
const TEMPLATE_ISSUE_COPY: Partial<Record<LibraryIssue["kind"], string>> = {
	duplicate_column: "A form template that lists it would hold two variables on one data column.",
	parent_missing: "A form template that lists it would lack a variable its display rule needs.",
	parent_order: "A form template that lists it would ask it before a variable its display rule needs."
};

function issueSentence(issue: LibraryIssue, byId: ReadonlyMap<string, LibraryVariable>): string {
	if (issue.template_id !== undefined)
		return TEMPLATE_ISSUE_COPY[issue.kind] ?? "A form template that lists it would no longer make a valid form.";
	const codes = (issue.variable_ids ?? [])
		.map(id => byId.get(id)?.code)
		.filter((code): code is string => Boolean(code));
	if (issue.kind === "option_missing" && issue.option_code && codes.length > 0)
		return `${codes.join(", ")} needs the answer “${issue.option_code}”, which is no longer one of the options.`;
	if (issue.kind === "duplicate_column" && issue.data_column)
		return `Two variables would write the same data column, ${issue.data_column}.`;
	return ISSUE_COPY[issue.kind];
}

/**
 * A save the library refused, in words: what did not happen, why, and what to change. Nothing is merged and
 * the edits stay on screen. A taken code is shown beside the code.
 */
export function saveRefusal(refusal: LibraryRefusal, byId: ReadonlyMap<string, LibraryVariable>): SaveRefusal {
	const nothing = "Nothing was saved.";
	switch (refusal.code) {
		case "library_code_conflict": {
			const code = refusal.taken?.code;
			const field = code
				? `This library already has a variable with the code ${code}.`
				: "This code is taken in this library.";
			return {
				message: `${nothing} ${field} Choose another code.`,
				fields: { code: field },
				variables: [],
				templates: []
			};
		}
		case "library_invalid": {
			const sentences = [...new Set(refusal.issues.map(issue => issueSentence(issue, byId)))];
			return {
				message: `${nothing} ${sentences.join(" ") || ISSUE_COPY.invalid_settings}`,
				fields: {},
				variables: [],
				templates: []
			};
		}
		case "library_dependency_conflict": {
			const sentences = [...new Set(refusal.issues.map(issue => issueSentence(issue, byId)))];
			return {
				message:
					`${nothing} This change would break what other variables or templates need. ${sentences.join(" ")}`.trim(),
				fields: {},
				variables: refusal.blockers?.variables ?? [],
				templates: refusal.blockers?.templates ?? []
			};
		}
		case "library_in_use":
			return {
				message: `${nothing} Other variables or templates need this variable.`,
				fields: {},
				variables: refusal.blockers?.variables ?? [],
				templates: refusal.blockers?.templates ?? []
			};
	}
}
