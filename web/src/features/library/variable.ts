import { plural } from "@/lib/labels";

import type { RawDefinition, RawQuestion } from "../forms/raw";
import { orgHref, projectHref } from "../shell/navigation";
import { LEVEL_LABEL, type LibraryScope } from "./model";
import { libraryCopy, parentsOf } from "./pick";
import type {
	LibrarySite,
	LibraryVariable,
	TemplateLink,
	UsageForm,
	UsageVersion,
	VariableLink,
	VariableUsage
} from "./schema";

/**
 * The variable page (LIBRARY-UI.md 4.3): its addresses, the usage in words, why it cannot be changed or deleted,
 * and the one-question preview. Pure, so the unit tests load it directly.
 */

/** Where the page is: a project's library, or the organization's. */
export type LibraryPlace =
	| { readonly scope: "project"; readonly org: string; readonly project: string }
	| { readonly scope: "organization"; readonly org: string };

/** The Library page of this place. */
export function libraryHref(place: LibraryPlace): string {
	return place.scope === "project" ? projectHref(place.org, place.project, "library") : orgHref(place.org, "library");
}

/** A variable's page in this place. A project's page opens every level; the organization's, its own two. */
export function variablePageHref(place: LibraryPlace, variableId: string): string {
	const segment = `library/variables/${encodeURIComponent(variableId)}`;
	return place.scope === "project" ? projectHref(place.org, place.project, segment) : orgHref(place.org, segment);
}

/** New variable in this place, preselecting the level of the filter shown, when it is one a variable can be added to. */
export function newVariableHref(place: LibraryPlace, level: string): string {
	const base = variablePageHref(place, "new");
	return level === "project" || level === "organization" || level.startsWith("site-")
		? `${base}?level=${encodeURIComponent(level)}`
		: base;
}

/** A version of a form that uses the variable, at its editor or history page. */
export function versionHref(form: UsageForm, version: UsageVersion): string {
	return projectHref(
		form.organization_slug,
		form.project_code,
		`forms/versions/${encodeURIComponent(version.version_code)}`
	);
}

/** "in this project", or "in this organization": the scope every count on the page is limited to. */
export function scopeWords(scope: LibraryScope): string {
	return scope === "project" ? "in this project" : "in this organization";
}

/** "Used in 3 forms in this project". Only forms the viewer can open are counted. */
export function usageHeading(scope: LibraryScope, count: number): string {
	if (count === 0) return `No form ${scopeWords(scope)} uses it`;
	return `Used in ${plural(count, "form")} ${scopeWords(scope)}`;
}

/** "Listed in 2 form templates", or that none lists it. */
export function templatesHeading(count: number): string {
	return count === 0 ? "No form template lists it" : `Listed in ${plural(count, "form template")}`;
}

/** The variables whose rules need this one, as a heading. */
export function dependentsHeading(count: number): string {
	return count === 0 ? "No other variable's rule needs it" : `Needed by ${plural(count, "variable")}`;
}

/** Version 3 of a form: "v3", and the state in the vocabulary's words beside it. */
export function versionLabel(version: UsageVersion): string {
	return version.title ? `v${version.version} · ${version.title}` : `v${version.version}`;
}

/** "Site · Fall Creek", "Organization": a linked variable's level, with its site when the page knows it. */
export function linkLevel(link: Pick<VariableLink, "level" | "site_id">, sites: readonly LibrarySite[]): string {
	if (link.level !== "site") return LEVEL_LABEL[link.level];
	const site = sites.find(candidate => candidate.id === link.site_id);
	return site ? `Site · ${site.name}` : LEVEL_LABEL.site;
}

/**
 * Whether a linked variable opens in this place. A project's library opens Universal, Organization and its own
 * project's variables; the organization's opens its own two. A refusal about an Organization variable may name
 * a variable of another project, which this page cannot open: it is named without a link.
 */
export function opensHere(
	place: LibraryPlace,
	projectId: string | null,
	link: Pick<VariableLink, "level" | "project_id">
): boolean {
	if (link.level === "universal" || link.level === "organization") return true;
	return place.scope === "project" && projectId !== null && link.project_id === projectId;
}

/**
 * A strong library ETag as the contract spells it: one quoted value, `"library-variable:<uuid>:<revision>"`.
 * A delete or save sends back the one the page read; anything else would earn a 428, so it is refused before
 * sending.
 */
const VARIABLE_ETAG =
	/^"library-variable:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]{0,15}"$/;

export function isVariableEtag(value: string): boolean {
	return VARIABLE_ETAG.test(value);
}

/* ── Who may change it ────────────────────────────────────────────────────── */

export type EditAccess =
	| { readonly kind: "edit" }
	/** Read-only, and the one line that says why (4.3): no disabled buttons. */
	| { readonly kind: "read-only"; readonly reason: string };

export const UNIVERSAL_READ_ONLY =
	"Universal variables are the same for every organization and cannot be changed here.";

/**
 * Whether the viewer may change or delete this variable, from the API's own answer (`can_edit`), with the
 * reason in words when not. Universal is never changed in the app, whoever asks.
 */
export function editAccess(
	variable: Pick<LibraryVariable, "level">,
	usage: Pick<VariableUsage, "can_edit">
): EditAccess {
	if (variable.level === "universal") return { kind: "read-only", reason: UNIVERSAL_READ_ONLY };
	if (usage.can_edit) return { kind: "edit" };
	if (variable.level === "organization")
		return {
			kind: "read-only",
			reason: "Organization variables are changed by the organization's owners and admins."
		};
	return { kind: "read-only", reason: "This project's variables are changed by its managers." };
}

/* ── Delete ───────────────────────────────────────────────────────────────── */

/** A save or delete refused because the variable changed since the page read it (4.3). Edits stay on screen. */
export const STALE_COPY = "This variable changed since you opened it. Reload to see the latest.";

/** What a delete keeps: the sentence every edit and delete dialog says about forms (L11). */
export const FORMS_KEEP_COPY = "Forms that already use this variable keep their copy.";

/**
 * Under a delete that is on its way. A sent delete cannot be called back, so closing the dialog never claims to
 * keep anything; what the delete ends in is told when it answers.
 */
export const DELETE_ON_ITS_WAY =
	"The delete is on its way. You can close this, but it may still go through; you will be told how it ended.";

/** After a toast about a delete that answered once its dialog was closed: the details wait in the dialog. */
export const DELETE_DETAILS_IN_DIALOG = "Open the delete dialog again for the details.";

export type DeleteBlock = {
	readonly templates: readonly TemplateLink[];
	readonly variables: readonly VariableLink[];
};

/** What stops a delete, from a usage answer or a `library_in_use` refusal; null when nothing does. */
export function deleteBlock(found: DeleteBlock): DeleteBlock | null {
	return found.templates.length > 0 || found.variables.length > 0 ? found : null;
}

/** "Remove it from these templates first", when templates list the variable (L13). */
export const TEMPLATES_FIRST = "Remove it from these templates first.";

/** "FixedNat4's display rule needs this variable. Change that rule first.", or the same for several (4.3). */
export function rulesFirst(variables: readonly Pick<VariableLink, "code">[]): string {
	if (variables.length === 1)
		return `${variables[0]?.code}'s display rule needs this variable. Change that rule first.`;
	return "These variables' display rules need this variable. Change those rules first.";
}

/* ── The preview ──────────────────────────────────────────────────────────── */

export type Preview = {
	/** The variable as a one-question form, after the questions its display rule or options need. */
	readonly raw: RawDefinition;
	/** The question the preview is about: the variable's copy. */
	readonly focusId: string;
	/** The variables asked first because this one needs them, nearest last, as the collector asks them. */
	readonly before: readonly LibraryVariable[];
	/** Variables its rule names that this library does not list; the preview leaves the rule out. */
	readonly missing: readonly string[];
};

/**
 * The variable as an observer meets it: a form of just this question, preceded by the variables its display
 * rule or answer options need, so the rule can be tried. Each is copied the way "Add from library" copies it
 * (`libraryCopy`), so the preview shows what a form would hold. A parent this library does not list leaves the
 * rule out, and the page says so rather than show a question that can never appear.
 */
export function previewDefinition(variable: LibraryVariable, byId: ReadonlyMap<string, LibraryVariable>): Preview {
	const ordered: LibraryVariable[] = [];
	const missing = new Set<string>();
	const placed = new Set<string>();
	const visiting = new Set<string>();
	function visit(current: LibraryVariable) {
		if (placed.has(current.id) || visiting.has(current.id)) return;
		visiting.add(current.id);
		for (const parentId of parentsOf(current)) {
			const parent = byId.get(parentId);
			if (parent) visit(parent);
			else missing.add(parentId);
		}
		visiting.delete(current.id);
		placed.add(current.id);
		ordered.push(current);
	}
	visit(variable);
	const ids = new Map(ordered.map(item => [item.id, item.settings.exportColumn || item.code]));
	const taken = new Set<string>();
	const questions: RawQuestion[] = [];
	for (const item of ordered) {
		const copy = libraryCopy(item, "2000-01-01T00:00:00Z", ids);
		// Two variables of one preview never share an ID; a repeat keeps the first.
		if (taken.has(copy.id)) continue;
		taken.add(copy.id);
		const { librarySource, ...question } = copy;
		void librarySource;
		const lacksParent = parentsOf(item).some(parentId => !byId.has(parentId));
		questions.push(lacksParent ? withoutRules(question) : question);
	}
	const focusId = ids.get(variable.id) ?? variable.code;
	return {
		raw: {
			version: "library-preview",
			columnNaming: "questionId",
			title: variable.settings.label,
			summary: "One library variable as observers see it.",
			source: variable.settings.source,
			status: "draft",
			inclusion: "Only this variable, after the variables it needs.",
			knownExportCollisions: [],
			protocolNotes: [],
			questions
		},
		focusId,
		before: ordered.filter(item => item.id !== variable.id),
		missing: [...missing]
	};
}

/** "Observers answer PlayType1 first, because this question depends on it." */
export function askedFirst(before: readonly Pick<LibraryVariable, "code">[]): string {
	const codes = before.map(item => item.code);
	const list = codes.length <= 2 ? codes.join(" and ") : `${codes.slice(0, -1).join(", ")} and ${codes.at(-1)}`;
	return `Observers answer ${list} first, because this question depends on ${codes.length === 1 ? "it" : "them"}.`;
}

function withoutRules(question: RawQuestion): RawQuestion {
	const { dependsOn, openedBy, dynamicFrom, ...rest } = question;
	void dependsOn;
	void openedBy;
	if (!dynamicFrom) return rest;
	// Options that follow a missing answer: every set's options, once each, so the question still shows them.
	const options = new Map<string, { code: string; label: string }>();
	for (const set of Object.values(dynamicFrom.sets))
		for (const option of set.options) if (!options.has(option.code)) options.set(option.code, option);
	return { ...rest, options: [...options.values()] };
}
