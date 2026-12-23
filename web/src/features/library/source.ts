import type { LibrarySource } from "@/lib/forms";
import type { Failure } from "@/lib/workspace/types";

import { projectHref } from "../shell/navigation";
import { LEVEL_LABEL } from "./model";
import type { Library, LibraryEntry, LibrarySite } from "./schema";

/**
 * Where a copied question's source tag leads (LIBRARY-UI.md 5.2). The tag is the saved record of where the
 * copy came from and never changes here; the project's one library read says whether its variable is still
 * there. Pure, so the unit tests load it directly.
 *
 * | Library read            | The variable          | Shown                                                  |
 * | ----------------------- | --------------------- | ------------------------------------------------------ |
 * | not asked yet, on its way | unknown             | the saved level and code, "Checking the library…"      |
 * | answered                | listed, by its UUID   | the saved level and code, the code linking to it       |
 * | answered                | not listed            | "no longer in the library", no link                    |
 * | failed                  | unknown               | the saved level and code, "Couldn't check the library" |
 */

/** The editor's one library read, shared by "Add from library" and the source lines. */
export type LibraryLoad =
	| { readonly status: "idle" | "loading" }
	| { readonly status: "failed"; readonly failure: Failure }
	| {
			readonly status: "done";
			readonly library: Library;
			/** A read again after a save is on its way; the counts shown may be out of date until it answers. */
			readonly refreshing?: boolean;
			/** The read again after a save failed: the variables are still known, the counts are not. */
			readonly refreshFailure?: Failure;
	  };

export type SourceState =
	| { readonly kind: "checking" }
	| { readonly kind: "found"; readonly entry: LibraryEntry; readonly href: string }
	| { readonly kind: "gone" }
	| { readonly kind: "unchecked"; readonly failure: Failure };

/**
 * A variable's own page in the project's library (WEB-63), where its settings, usage and delete live. The
 * Library page still opens `?variable=<id>` in place for links made before the page existed.
 */
export function variableHref(org: string, project: string, variableId: string): string {
	return projectHref(org, project, `library/variables/${encodeURIComponent(variableId)}`);
}

export function sourceState(tag: LibrarySource, load: LibraryLoad, org: string, project: string): SourceState {
	if (load.status === "failed") return { kind: "unchecked", failure: load.failure };
	if (load.status !== "done") return { kind: "checking" };
	// By identity only: a same-code variable on another level is a different variable.
	const entry = load.library.variables.find(candidate => candidate.variable.id === tag.variableId);
	if (!entry) {
		// Not in the list on screen while it is being read again (a variable saved a moment ago), or after that
		// read failed, is not yet known to be gone: only a good read that lacks it says so.
		if (load.refreshing) return { kind: "checking" };
		if (load.refreshFailure) return { kind: "unchecked", failure: load.refreshFailure };
		return { kind: "gone" };
	}
	return { kind: "found", entry, href: variableHref(org, project, entry.variable.id) };
}

/** "Universal", or for a site's variable the site's name once the library names it: "Fall Creek site". */
export function sourceLevel(tag: LibrarySource, state: SourceState, sites: readonly LibrarySite[]): string {
	if (tag.level === "site" && state.kind === "found") {
		const site = sites.find(candidate => candidate.id === state.entry.variable.site_id);
		if (site) return `${site.name} site`;
	}
	return LEVEL_LABEL[tag.level];
}

/**
 * The tracked usage, from the read: saved forms only, never this page's unsaved edits. A project's pages count
 * its forms; the organization's Library pages count every project's (LIBRARY-UI.md 4.3).
 */
export function usageText(count: number, reach: UsageReach = "project", scope: UsageScope = "project"): string {
	const place = scope === "organization" ? "this organization" : "this project";
	if (reach === "open") {
		if (count === 0) return `No form you can open in ${place} uses it yet.`;
		return count === 1
			? `Used in 1 form you can open in ${place}.`
			: `Used in ${count} forms you can open in ${place}.`;
	}
	if (count === 0) return `No saved form in ${place} uses it yet.`;
	return count === 1 ? `Used in 1 saved form in ${place}.` : `Used in ${count} saved forms in ${place}.`;
}

/** Where the counted forms are: one project's, or the whole organization's. */
export type UsageScope = "project" | "organization";

/**
 * Whose count it is. The library counts the forms the person can read: a manager reads every saved draft and
 * version, so the count is the project's; a viewer reads only published and retired versions, so it is
 * theirs, as the Library page's footnote says ("among the forms you can open").
 */
export type UsageReach = "project" | "open";

/** What the source line says while the project's library is still being read for the first time. */
export const SOURCE_CHECKING = "Checking the library…";

/** In place of the usage while the library is read again after a save: the count shown may be out of date. */
export const USAGE_CHECKING = "Checking how many saved forms use it…";
/** In place of the usage once that read again failed: the variable is still known, its count is not. */
export const USAGE_UNCHECKED = "Couldn't check how many saved forms use it now.";

/**
 * Whether reading again can answer differently. Not after a refusal: no access, a project that is gone, or a
 * page older than Activity Maps, which needs a reload. Signed out still can, once the person signs in.
 */
export function retryHelps(failure: Failure): boolean {
	return failure.kind !== "rejected";
}

/** Whether a definition carries any source tag, so saving it can change the library's usage counts. */
export function hasSourceTags(definition: { readonly questions: readonly { readonly librarySource?: unknown }[] }) {
	return definition.questions.some(question => question.librarySource !== undefined);
}
