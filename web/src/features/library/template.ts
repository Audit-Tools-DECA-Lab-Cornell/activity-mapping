import { z } from "zod";

import type { LibraryIssue } from "@/lib/api/errors";
import { plural } from "@/lib/labels";

import { moveQuestion } from "../forms/operations";
import type { RawDefinition, RawQuestion } from "../forms/raw";
import { orgHref, projectHref } from "../shell/navigation";
import { LEVEL_LABEL } from "./model";
import { libraryCopy, parentsOf } from "./pick";
import type { LibraryVariable } from "./schema";
import type { LibraryPlace } from "./variable";

/**
 * Form templates (LIBRARY-UI.md section 6, contract "Templates"): named, ordered lists of Universal and
 * Organization variables that a new form starts from. A template holds references, never copies (L12): what it
 * shows is always the variables as the library holds them now (C5). Pure, so the unit tests load it directly.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ROUNDS = ["standard", "inventory"] as const;
export type Round = (typeof ROUNDS)[number];

/** The rounds in Janet's words (6.1): the column heading and the New form dialog's groups. */
export const ROUND_LABEL: Record<Round, string> = {
	standard: "Behaviour",
	inventory: "Inventory and Conditions"
};

export type TemplateLevel = "universal" | "organization";

/** The limits the API holds (contract "Templates"): checked here first so a typed change is never sent to fail. */
export const TEMPLATE_NAME_MAX = 200;
export const TEMPLATE_DESCRIPTION_MAX = 1000;
export const TEMPLATE_VARIABLES_MAX = 300;

/** `GET …/library/templates`: one row per template the caller can see. Keys the web does not use are dropped. */
export const templateSummarySchema = z.object({
	id: z.string().regex(UUID),
	level: z.enum(["universal", "organization"]),
	organization_id: z.string().nullish(),
	name: z.string().min(1),
	description: z.string(),
	round: z.enum(ROUNDS),
	variable_count: z.number().int().min(0),
	revision: z.number().int().min(1),
	etag: z.string().min(1)
});

export const templateListSchema = z.array(templateSummarySchema);

/** `GET …/library/templates/{id}`: the summary, the ordered variable references and the times. */
export const templateDetailSchema = templateSummarySchema.extend({
	variable_ids: z.array(z.string().regex(UUID)),
	created_at: z.string().min(1),
	updated_at: z.string().min(1)
});

export type TemplateSummary = z.infer<typeof templateSummarySchema>;
export type TemplateDetail = z.infer<typeof templateDetailSchema>;

/** What a create or a replace sends: the whole template (contract `TemplateBody`). */
export type TemplateBody = {
	readonly name: string;
	readonly description: string;
	readonly round: Round;
	readonly variable_ids: readonly string[];
};

/**
 * A strong template ETag as the contract spells it, `"library-template:<uuid>:<revision>"`. A save or delete
 * sends back the one the page read; anything else would earn a 428, so it is refused before sending.
 */
const TEMPLATE_ETAG =
	/^"library-template:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]{0,15}"$/;

export function isTemplateEtag(value: string): boolean {
	return TEMPLATE_ETAG.test(value);
}

/**
 * What the New form dialog offers besides Blank (6.3): the templates the project can see, or why they could not be
 * read. A failed read is said, never shown as no templates.
 */
export type TemplateChoices =
	| { readonly status: "done"; readonly templates: readonly TemplateSummary[] }
	| { readonly status: "failed"; readonly message: string };

/* ── Addresses ────────────────────────────────────────────────────────────── */

/** The Form templates view of this place's Library page. */
export function templatesHref(place: LibraryPlace): string {
	return place.scope === "project"
		? projectHref(place.org, place.project, "library/templates")
		: orgHref(place.org, "library/templates");
}

/** One template's page in this place. */
export function templatePageHref(place: LibraryPlace, templateId: string): string {
	return `${templatesHref(place)}/${encodeURIComponent(templateId)}`;
}

/** New template: organization owners and admins, on the organization's Library page only (6.2). */
export function newTemplateHref(org: string): string {
	return orgHref(org, "library/templates/new");
}

/** The Forms page with the New form dialog open on this template (6.1, "Start a form from this"). */
export function startFormHref(org: string, project: string, templateId: string): string {
	return projectHref(org, project, `forms?template=${encodeURIComponent(templateId)}`);
}

/* ── Lists ────────────────────────────────────────────────────────────────── */

const ROUND_ORDER: Record<Round, number> = { standard: 0, inventory: 1 };
const LEVEL_ORDER: Record<TemplateLevel, number> = { universal: 0, organization: 1 };

function compareTemplates(a: TemplateSummary, b: TemplateSummary): number {
	return (
		ROUND_ORDER[a.round] - ROUND_ORDER[b.round] ||
		LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
		a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
		a.id.localeCompare(b.id)
	);
}

/** Behaviour before Inventory and Conditions; within a round Universal first, then the organization's, by name. */
export function sortedTemplates<T extends TemplateSummary>(templates: readonly T[]): T[] {
	return [...templates].sort(compareTemplates);
}

export type TemplateGroup<T extends TemplateSummary = TemplateSummary> = {
	readonly round: Round;
	readonly label: string;
	readonly templates: readonly T[];
};

/** The New form dialog's groups (6.3): by round, Universal first and then the organization's. Empty rounds are left out. */
export function templateGroups<T extends TemplateSummary>(templates: readonly T[]): TemplateGroup<T>[] {
	const sorted = sortedTemplates(templates);
	return ROUNDS.map(round => ({
		round,
		label: ROUND_LABEL[round],
		templates: sorted.filter(template => template.round === round)
	})).filter(group => group.templates.length > 0);
}

/** "Universal", "Organization": a template's level. */
export function templateLevelLabel(level: TemplateLevel): string {
	return LEVEL_LABEL[level];
}

/** "12 variables · Behaviour": what a choice says under its name. */
export function templateSummaryText(template: Pick<TemplateSummary, "variable_count" | "round">): string {
	return `${plural(template.variable_count, "variable")} · ${ROUND_LABEL[template.round]}`;
}

/* ── The variables, as a form would hold them ─────────────────────────────── */

/** The copy time the template's own views stamp: the server stamps the real one when a form starts (C5). */
const VIEW_COPIED_AT = "2000-01-01T00:00:00Z";

export type TemplateCopies = {
	/** The variables the library lists, copied in the template's order as a form started now would hold them. */
	readonly raw: RawDefinition;
	/** Referenced variables the library read does not list, in the template's order. */
	readonly missing: readonly string[];
};

/**
 * The template as a form started from it now would hold it: each variable copied in the template's order, its
 * ID and data column the variable's data column, its display rule naming its parent's data column, and its
 * source tag (C1). The server builds the real draft the same way at the moment a form starts; this is for the
 * template's own views and rules only, never sent (6.3). A reference the library does not list is left out and
 * named in `missing`; a copy whose parent is missing keeps its rule out of the copy, so the view never shows a
 * question that can never appear.
 */
export function templateCopies(
	ids: readonly string[],
	byId: ReadonlyMap<string, LibraryVariable>,
	title = "Form template"
): TemplateCopies {
	const columns = new Map<string, string>();
	for (const id of ids) {
		const variable = byId.get(id);
		if (variable) columns.set(id, variable.settings.exportColumn);
	}
	const missing: string[] = [];
	const questions: RawQuestion[] = [];
	for (const id of ids) {
		const variable = byId.get(id);
		if (!variable) {
			missing.push(id);
			continue;
		}
		const copy = libraryCopy(variable, VIEW_COPIED_AT, columns);
		questions.push(parentsOf(variable).every(parent => columns.has(parent)) ? copy : withoutRules(copy));
	}
	return {
		raw: {
			version: "template-view",
			columnNaming: "questionId",
			title,
			summary: "A form template as observers would see a form started from it now.",
			source: "Form template",
			status: "draft",
			inclusion: "The template's variables, in its order.",
			knownExportCollisions: [],
			protocolNotes: [],
			questions
		},
		missing
	};
}

function withoutRules(question: RawQuestion): RawQuestion {
	const { dependsOn, openedBy, dynamicFrom, ...rest } = question;
	void dependsOn;
	void openedBy;
	if (!dynamicFrom) return rest;
	const options = new Map<string, { code: string; label: string }>();
	for (const set of Object.values(dynamicFrom.sets))
		for (const option of set.options) if (!options.has(option.code)) options.set(option.code, option);
	return { ...rest, options: [...options.values()] };
}

/* ── Changing the list ────────────────────────────────────────────────────── */

export type TemplateEdit =
	| { readonly ok: true; readonly ids: string[] }
	| { readonly ok: false; readonly problem: string };

/**
 * The template after "Add from library": the picker's copies (pick.ts) join the end, in the order it resolved
 * them, so every parent arrives before the variable that needs it (C3). What is already listed keeps its place:
 * a template keeps exactly the order the manager gave it (6.2).
 */
export function appendPicked(ids: readonly string[], added: readonly RawQuestion[]): string[] {
	const next = [...ids];
	for (const question of added) {
		const id = question.librarySource?.variableId;
		if (id && !next.includes(id)) next.push(id);
	}
	return next;
}

/**
 * Moves a variable to `target` (0-based), refused with the question list's own sentence when a variable would
 * then come before one its rule needs (6.2, C3): the move is checked on the copies, as a form would hold them.
 */
export function moveInTemplate(
	ids: readonly string[],
	id: string,
	target: number,
	byId: ReadonlyMap<string, LibraryVariable>
): TemplateEdit {
	const from = ids.indexOf(id);
	if (from < 0 || !Number.isInteger(target) || target < 0 || target >= ids.length)
		return { ok: false, problem: "Choose a position within this template." };
	if (from === target) return { ok: true, ids: [...ids] };
	const moved = [...ids];
	moved.splice(from, 1);
	moved.splice(target, 0, id);
	const variable = byId.get(id);
	const { raw, missing } = templateCopies(ids, byId);
	// With a reference the library does not list, the copies no longer match the list one for one, and nothing
	// here can say what that reference needs: the move is left to the API's check on Save.
	if (!variable || missing.length > 0) return { ok: true, ids: moved };
	const edit = moveQuestion(raw, variable.settings.exportColumn, target);
	if (!edit.ok) return { ok: false, problem: edit.problem };
	return { ok: true, ids: moved };
}

/**
 * Takes a variable out of the template, refused while another listed variable's display rule or answer options
 * need it: removing it would leave that variable's rule pointing at nothing, which the API refuses too.
 */
export function removeFromTemplate(
	ids: readonly string[],
	id: string,
	byId: ReadonlyMap<string, LibraryVariable>
): TemplateEdit {
	if (!ids.includes(id)) return { ok: false, problem: "This variable is not in the template." };
	const dependent = ids
		.filter(other => other !== id)
		.map(other => byId.get(other))
		.find(other => other !== undefined && parentsOf(other).includes(id));
	if (dependent)
		return {
			ok: false,
			problem: `“${dependent.settings.label}” uses this variable's answer. Remove ${dependent.code} first.`
		};
	return { ok: true, ids: ids.filter(other => other !== id) };
}

/* ── What the API would refuse ────────────────────────────────────────────── */

export type TemplateProblem = { readonly index: number; readonly id: string; readonly sentence: string };

/**
 * What stops this list being saved, each at its position, by the API's own rules (contract "Templates"): every
 * reference a Universal or Organization variable the library lists, each once, no two on one data column, one
 * variable at most that records who observed, and every parent listed before the variable that needs it. The
 * editor builds lists that pass; this catches a library that changed under the page. Empty when it would pass.
 */
export function templateProblems(
	ids: readonly string[],
	byId: ReadonlyMap<string, LibraryVariable>
): TemplateProblem[] {
	const problems: TemplateProblem[] = [];
	const seen = new Set<string>();
	const columns = new Map<string, string>();
	let observer: LibraryVariable | null = null;
	ids.forEach((id, index) => {
		const add = (sentence: string) => problems.push({ index, id, sentence });
		const variable = byId.get(id);
		if (!variable)
			return add("It is not in the organization's library any more, or you can no longer open it. Remove it.");
		if (variable.level !== "universal" && variable.level !== "organization")
			return add(
				`${variable.code} belongs to a project or a site. A template lists Universal and Organization variables only.`
			);
		if (seen.has(id)) return add(`${variable.code} is listed twice. Remove one of them.`);
		seen.add(id);
		const column = variable.settings.exportColumn;
		const holder = columns.get(column);
		if (holder !== undefined) add(`${variable.code} uses the same data column as ${holder}. Remove one of them.`);
		else columns.set(column, variable.code);
		if (variable.settings.role === "observer") {
			if (observer)
				add(
					`${variable.code} records who observed, as ${observer.code} does. A form has one question for that.`
				);
			else observer = variable;
		}
		for (const parentId of parentsOf(variable)) {
			const at = ids.indexOf(parentId);
			const parent = byId.get(parentId);
			const name = parent?.code ?? "a variable";
			if (at < 0)
				add(
					`${variable.code} needs ${name}, which this template does not list. Add ${name}, or remove ${variable.code}.`
				);
			else if (at > index) add(`Keep ${variable.code} after ${name} because it uses that answer.`);
		}
	});
	return problems;
}

/** Why the fields cannot be sent as they are, by field, or an empty object. */
export function templateFieldProblems(fields: {
	readonly name: string;
	readonly description: string;
	readonly count: number;
}): { name?: string; description?: string; variables?: string } {
	const problems: { name?: string; description?: string; variables?: string } = {};
	const name = fields.name.trim();
	if (name === "") problems.name = "Enter a name for the template.";
	else if (fields.name.length > TEMPLATE_NAME_MAX) problems.name = `Use ${TEMPLATE_NAME_MAX} characters or fewer.`;
	if (fields.description.length > TEMPLATE_DESCRIPTION_MAX)
		problems.description = `Use ${TEMPLATE_DESCRIPTION_MAX} characters or fewer.`;
	if (fields.count === 0) problems.variables = "Add at least one variable from the library.";
	else if (fields.count > TEMPLATE_VARIABLES_MAX)
		problems.variables = `A template holds at most ${TEMPLATE_VARIABLES_MAX} variables. Remove ${fields.count - TEMPLATE_VARIABLES_MAX}.`;
	return problems;
}

/**
 * A `library_invalid` refusal of a template save in words, naming the variable at each position it points at
 * (`["variable_ids", 3]`). Kinds the template rules cannot meet keep a general sentence. Each sentence once.
 */
export function templateIssueSentences(
	issues: readonly LibraryIssue[],
	ids: readonly string[],
	byId: ReadonlyMap<string, LibraryVariable>
): string[] {
	const sentences = issues.map(issue => {
		const index = issue.path[0] === "variable_ids" && typeof issue.path[1] === "number" ? issue.path[1] : null;
		const id = index === null ? undefined : ids[index];
		const name = id === undefined ? null : (byId.get(id)?.code ?? "A variable");
		if (name === null) {
			if (issue.path.length === 0) return "Check the name, the description and the round.";
			return "These variables do not make a form that passes the form checks together.";
		}
		switch (issue.kind) {
			case "reference_unavailable":
				return `${name} is not in this organization's library any more, or you can no longer open it.`;
			case "reference_scope":
				return `${name} belongs to a project or a site. A template lists Universal and Organization variables only.`;
			case "duplicate_variable":
				return `${name} is listed twice.`;
			case "duplicate_column":
				return issue.data_column
					? `${name} uses the data column ${issue.data_column}, as another variable in this template does.`
					: `${name} uses a data column that another variable in this template uses too.`;
			case "parent_missing":
				return `${name} needs a variable that this template does not list.`;
			case "parent_order":
				return `${name} comes before a variable its display rule needs.`;
			case "option_missing":
			case "reference_type":
				return `${name}'s display rule needs an answer that its parent no longer has.`;
			case "invalid_settings":
				return `${name} records who observed, as another variable in this template does. A form has one question for that.`;
			default:
				return `${name} cannot be in this template as it is.`;
		}
	});
	return [...new Set(sentences)];
}
