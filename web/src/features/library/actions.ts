"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { apiRequestError, failedWrite, UNCONFIRMED_CHANGE_COPY, wasRefused } from "@/lib/api/errors";
import { resolveOrg, resolveProject } from "@/lib/api/workspace";
import { PRODUCT_NAME } from "@/lib/brand";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";
import { toFailure } from "@/lib/workspace/result";
import type { Failure } from "@/lib/workspace/types";

import { readLibrary, readProjectLibrary, readVariable } from "./read";
import { type LibraryRefusal, libraryRefusalOf, namedBlockers } from "./refusals";
import { LEVELS, type Library, SECTIONS, type VariableDetail } from "./schema";
import { type DeleteBlock, isVariableEtag, STALE_COPY, UNIVERSAL_READ_ONLY } from "./variable";
import { createVariables, deleteVariable, replaceVariable } from "./write";

/**
 * The library as the form editor reads it: the project's own scoped read, the one its Library page makes.
 * It is asked when a manager first opens "Add from library" (WEB-65), or when a question copied from the
 * library is first shown, to link its source (LIBRARY-UI.md 5.2). The editor keeps one answer for the rest
 * of the page and asks again after a save that may change the usage counts. Project managers and viewers
 * may read the library, as its page allows; the role is checked before the read is sent (the API checks
 * access too). Only managers are offered the picker. It changes nothing, so no page is refreshed.
 */

const input = z.object({ org: z.string().min(1).max(200), project: z.string().min(1).max(200) });

export type EditorLibraryResult =
	| { readonly status: "done"; readonly library: Library }
	| { readonly status: "failed"; readonly failure: Failure };

function failed(code: string, message: string): EditorLibraryResult {
	return { status: "failed", failure: { code, kind: "rejected", message } };
}

export async function readEditorLibraryAction(request: z.input<typeof input>): Promise<EditorLibraryResult> {
	const parsed = input.safeParse(request);
	if (!parsed.success) return failed("bad_request", "The request was not understood. Reload the page and try again.");
	try {
		const ref = await resolveProject(parsed.data.org, parsed.data.project);
		if (!ref) return failed("not_found", "This project is no longer there.");
		if (!projectAbilities(ref.role).read)
			return failed("role_required", "Only project managers and viewers can open the project library.");
		return { status: "done", library: await readProjectLibrary(ref.id) };
	} catch (error) {
		// Anything that is not an Activity Mapper or network failure is rethrown there.
		return { status: "failed", failure: toFailure(error) };
	}
}

/* ── One variable: where it is and who may change it ───────────────────────── */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A project's library (`project` given) or the organization's. */
const place = {
	org: z.string().min(1).max(200),
	project: z.string().min(1).max(200).optional(),
	variable: z.string().regex(UUID)
};

type Scoped = { readonly scope: "project" | "organization"; readonly scopeId: string };

/** Who may read the variable's library here: the page's own gate, checked again before any request. */
async function readScope(org: string, project: string | undefined): Promise<Scoped | string> {
	if (project !== undefined) {
		const ref = await resolveProject(org, project);
		if (!ref) return "This project is no longer there.";
		if (!projectAbilities(ref.role).read) return "Only project managers and viewers can open the project library.";
		return { scope: "project", scopeId: ref.id };
	}
	const orgRef = await resolveOrg(org);
	if (!orgRef) return "This organization is no longer there.";
	if (!orgAbilities(orgRef.role).manage)
		return "Only organization owners and admins can open the organization library.";
	return { scope: "organization", scopeId: orgRef.id };
}

/**
 * Who may change a variable of this level here (L10): Organization variables, the organization's owners and
 * admins, from either library; Project and Site variables, the project's managers and the organization's
 * owners and admins, from the project's library; Universal, nobody. The API decides again; this only keeps
 * the page from sending a request it knows will be refused.
 */
async function changeScope(
	org: string,
	project: string | undefined,
	level: (typeof LEVELS)[number]
): Promise<Scoped | string> {
	if (level === "universal") return UNIVERSAL_READ_ONLY;
	const orgRef = await resolveOrg(org);
	const orgManager = orgAbilities(orgRef?.role ?? null).manage;
	if (project === undefined) {
		if (!orgRef) return "This organization is no longer there.";
		if (!orgManager) return "Only organization owners and admins can change the organization library.";
		if (level !== "organization") return "This variable belongs to a project. Change it in that project's library.";
		return { scope: "organization", scopeId: orgRef.id };
	}
	const ref = await resolveProject(org, project);
	if (!ref) return "This project is no longer there.";
	if (level === "organization" && !orgManager)
		return "Organization variables are changed by the organization's owners and admins.";
	if (level !== "organization" && !(projectAbilities(ref.role).manage || orgManager))
		return "This project's variables are changed by its managers.";
	return { scope: "project", scopeId: ref.id };
}

/**
 * The scope's whole library, read again: after a create whose answer never came back, to show the manager what
 * the library holds now before anything is adopted. It changes nothing, so nothing is refreshed.
 */
export async function readScopeLibraryAction(request: { org: string; project?: string }): Promise<EditorLibraryResult> {
	const parsed = z.object({ org: place.org, project: place.project }).safeParse(request);
	if (!parsed.success) return failed("bad_request", "The request was not understood. Reload the page and try again.");
	try {
		const scoped = await readScope(parsed.data.org, parsed.data.project);
		if (typeof scoped === "string") return failed("role_required", scoped);
		return { status: "done", library: await readLibrary(scoped.scope, scoped.scopeId) };
	} catch (error) {
		return { status: "failed", failure: toFailure(error) };
	}
}

export type VariableCheckResult =
	| { readonly status: "present"; readonly etag: string; readonly revision: number }
	| { readonly status: "gone" }
	| { readonly status: "failed"; readonly failure: Failure };

/**
 * Whether the variable is still in the library, and at which revision. The delete dialog asks after its own
 * call was lost on the way back, because only the library can say whether that delete landed. It changes
 * nothing, so nothing is refreshed.
 */
export async function checkVariableAction(request: z.input<z.ZodObject<typeof place>>): Promise<VariableCheckResult> {
	const parsed = z.object(place).safeParse(request);
	if (!parsed.success)
		return {
			status: "failed",
			failure: {
				code: "bad_request",
				kind: "rejected",
				message: "The request was not understood. Reload the page."
			}
		};
	try {
		const scoped = await readScope(parsed.data.org, parsed.data.project);
		if (typeof scoped === "string")
			return { status: "failed", failure: { code: "role_required", kind: "rejected", message: scoped } };
		const found = await readVariable(scoped.scope, scoped.scopeId, parsed.data.variable);
		return { status: "present", etag: found.etag, revision: found.revision };
	} catch (error) {
		const failure = toFailure(error);
		if (failure.code === "not_found") return { status: "gone" };
		return { status: "failed", failure };
	}
}

/* ── Delete ───────────────────────────────────────────────────────────────── */

const deleteInput = z.object({
	...place,
	level: z.enum(LEVELS),
	etag: z.string().min(1).max(200)
});

export type DeleteVariableResult =
	| { readonly status: "deleted" }
	/** A template lists it or another variable's rule needs it: the complete list the refusal named. */
	| { readonly status: "in-use"; readonly block: DeleteBlock }
	/** It changed since the page read it (412), or the page's ETag was refused (428). Nothing was deleted. */
	| { readonly status: "stale"; readonly message: string }
	/** It is no longer in the library: deleted elsewhere, by this delete whose reply was lost, or hidden now. */
	| { readonly status: "gone"; readonly message: string }
	/** `reload`: the library refused for a reason the page must read again to see; Delete is not offered again. */
	| { readonly status: "failed"; readonly message: string; readonly reload?: boolean };

const NOTHING = "Nothing was deleted.";
const GONE_COPY = "This variable is no longer in the library, or you can no longer open it.";
const IN_USE_UNNAMED = `Other variables or templates still need this variable, but ${PRODUCT_NAME} did not say which. Reload the page to see what uses it.`;

/**
 * Deletes one variable, if it is still as the page read it (`If-Match`). Existing forms keep their copies and
 * never block (L11). A refusal says what did not happen and why. A delete that was not answered is checked by
 * reading the variable again, never by sending the delete again: gone means it is gone, by whatever hand,
 * and still there means it was not deleted.
 */
export async function deleteVariableAction(request: z.input<typeof deleteInput>): Promise<DeleteVariableResult> {
	const parsed = deleteInput.safeParse(request);
	if (!parsed.success)
		return {
			status: "failed",
			message: `${NOTHING} The request was not understood. Reload the page and try again.`
		};
	const { org, project, variable, level, etag } = parsed.data;
	if (!isVariableEtag(etag)) return { status: "stale", message: `${NOTHING} ${STALE_COPY}` };
	let scoped: Scoped | string;
	try {
		scoped = await changeScope(org, project, level);
	} catch (error) {
		return { status: "failed", message: `${NOTHING} ${toFailure(error).message}` };
	}
	if (typeof scoped === "string") return { status: "failed", message: `${NOTHING} ${scoped}` };
	try {
		await deleteVariable(scoped.scope, scoped.scopeId, variable, etag);
	} catch (error) {
		const failure = apiRequestError(error);
		if (failure.code === "library_in_use") {
			// Only blockers that are named block with a list; an unreadable or empty list proves nothing.
			const blockers = namedBlockers(failure.libraryBlockers);
			if (blockers)
				return { status: "in-use", block: { templates: blockers.templates, variables: blockers.variables } };
			return { status: "failed", message: `${NOTHING} ${IN_USE_UNNAMED}`, reload: true };
		}
		if (failure.status === 412 || failure.status === 428)
			return { status: "stale", message: `${NOTHING} ${STALE_COPY}` };
		if (failure.status === 404) return { status: "gone", message: `${NOTHING} ${GONE_COPY}` };
		if (wasRefused(failure)) return { status: "failed", message: failedWrite(NOTHING, failure) };
		return afterLostReply(scoped, variable);
	}
	revalidatePath(`/o/${org}`, "layout");
	return { status: "deleted" };
}

/** The delete was not answered, or failed on the API's side: read the variable to learn what happened. */
async function afterLostReply(scoped: Scoped, variable: string): Promise<DeleteVariableResult> {
	try {
		await readVariable(scoped.scope, scoped.scopeId, variable);
		return {
			status: "failed",
			message: `${PRODUCT_NAME} did not confirm the delete. The variable is still in the library, so nothing was deleted. Try again.`
		};
	} catch (error) {
		const failure = apiRequestError(error);
		if (failure.status === 404)
			return {
				status: "gone",
				message: `${PRODUCT_NAME} did not confirm the delete, and the variable is no longer in the library.`
			};
		return { status: "failed", message: UNCONFIRMED_CHANGE_COPY };
	}
}

/* ── Create ───────────────────────────────────────────────────────────────── */

const settings = z.record(z.string(), z.unknown());

const createItem = z.object({
	client_key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
	level: z.enum(["organization", "project", "site"]),
	site_id: z.string().regex(UUID).optional(),
	code: z.string().min(1).max(100),
	group: z.string().min(1).max(100),
	section: z.enum(SECTIONS),
	settings
});

const createInput = z.object({
	org: z.string().min(1).max(200),
	project: z.string().min(1).max(200).optional(),
	items: z.array(createItem).min(1).max(2)
});

export type CreateVariablesResult =
	/** In the order sent, matched by client key. */
	| { readonly status: "created"; readonly variables: readonly { clientKey: string; variable: VariableDetail }[] }
	| { readonly status: "refused"; readonly refusal: LibraryRefusal }
	/** No answer, or a failure on the library's side: the variables may exist. Read the library before saying more. */
	| { readonly status: "unconfirmed" }
	| { readonly status: "failed"; readonly message: string };

const NOT_SAVED = "Nothing was saved.";
const UNCONFIRMED_SAVE = `${PRODUCT_NAME} could not confirm the save.`;

/**
 * Creates one variable, or a parent and its child in one all-or-nothing request (contract "Endpoints", WEB-63 and
 * WEB-66). Both items go to one library, which the person must be allowed to change here; nothing is sent
 * otherwise. A refusal is returned with the library's details. An unanswered create is never sent again: the
 * caller reads the library and lets the manager inspect what is there before anything is adopted.
 */
export async function createVariablesAction(request: z.input<typeof createInput>): Promise<CreateVariablesResult> {
	const parsed = createInput.safeParse(request);
	if (!parsed.success)
		return {
			status: "failed",
			message: `${NOT_SAVED} The request was not understood. Reload the page and try again.`
		};
	const { org, project, items } = parsed.data;
	const [first] = items;
	if (!first || items.some(item => item.level !== first.level || item.site_id !== first.site_id))
		return { status: "failed", message: `${NOT_SAVED} A variable and its parent are saved to the same library.` };
	if ((first.level === "site") !== (first.site_id !== undefined))
		return { status: "failed", message: `${NOT_SAVED} Choose the site again.` };
	let scoped: Scoped | string;
	try {
		scoped = await changeScope(org, project, first.level);
	} catch (error) {
		return { status: "failed", message: `${NOT_SAVED} ${toFailure(error).message}` };
	}
	if (typeof scoped === "string") return { status: "failed", message: `${NOT_SAVED} ${scoped}` };
	try {
		const created = await createVariables(scoped.scope, scoped.scopeId, items);
		revalidatePath(`/o/${org}`, "layout");
		return { status: "created", variables: created };
	} catch (error) {
		const failure = apiRequestError(error);
		const refusal = libraryRefusalOf(failure);
		if (refusal) return { status: "refused", refusal };
		if (wasRefused(failure)) return { status: "failed", message: failedWrite(NOT_SAVED, failure) };
		return { status: "unconfirmed" };
	}
}

/* ── Replace ──────────────────────────────────────────────────────────────── */

const replaceInput = z.object({
	...place,
	level: z.enum(LEVELS),
	etag: z.string().min(1).max(200),
	body: z.object({ group: z.string().min(1).max(100), section: z.enum(SECTIONS), settings })
});

export type ReplaceVariableResult =
	| { readonly status: "saved"; readonly variable: VariableDetail }
	| { readonly status: "refused"; readonly refusal: LibraryRefusal }
	/**
	 * It changed since the page read it (412, 428), or another save landed while this one went unanswered.
	 * `unsure`: more than one did, so this one may have landed first and been changed since.
	 */
	| { readonly status: "stale"; readonly unsure?: true }
	| { readonly status: "gone"; readonly message: string }
	/**
	 * The save went unanswered, and the variable could not be read to settle it: it may have landed. `again`: whether
	 * reading it once more could tell.
	 */
	| { readonly status: "unconfirmed"; readonly message: string; readonly again: boolean }
	| { readonly status: "failed"; readonly message: string };

/** The revision an ETag names, or null when it names none. */
function revisionOf(etag: string): number | null {
	const match = /:(\d+)"$/.exec(etag);
	return match ? Number(match[1]) : null;
}

/** Key-order-free comparison of two JSON values, absent and null alike. */
function same(left: unknown, right: unknown): boolean {
	if (left === right || (left == null && right == null)) return true;
	if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
	if (Array.isArray(left) !== Array.isArray(right)) return false;
	if (Array.isArray(left))
		return (
			left.length === (right as unknown[]).length &&
			left.every((value, index) => same(value, (right as unknown[])[index]))
		);
	const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
	return [...keys].every(key =>
		same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
	);
}

/**
 * Replaces a variable's group, section and settings, if it is still as the page read it (`If-Match`). Nothing is
 * merged. A refusal is returned with what it names. A save that went unanswered is checked by reading the variable:
 * if it now holds exactly what was sent, the save landed; if someone else saved meanwhile, it is stale; if it is
 * unchanged, nothing was saved. It is never sent again on its own.
 */
export async function replaceVariableAction(request: z.input<typeof replaceInput>): Promise<ReplaceVariableResult> {
	const parsed = replaceInput.safeParse(request);
	if (!parsed.success)
		return {
			status: "failed",
			message: `${NOT_SAVED} The request was not understood. Reload the page and try again.`
		};
	const { org, project, variable, level, etag, body } = parsed.data;
	if (!isVariableEtag(etag)) return { status: "stale" };
	let scoped: Scoped | string;
	try {
		scoped = await changeScope(org, project, level);
	} catch (error) {
		return { status: "failed", message: `${NOT_SAVED} ${toFailure(error).message}` };
	}
	if (typeof scoped === "string") return { status: "failed", message: `${NOT_SAVED} ${scoped}` };
	try {
		const saved = await replaceVariable(scoped.scope, scoped.scopeId, variable, etag, body);
		revalidatePath(`/o/${org}`, "layout");
		return { status: "saved", variable: saved };
	} catch (error) {
		const failure = apiRequestError(error);
		const refusal = libraryRefusalOf(failure);
		if (refusal) return { status: "refused", refusal };
		if (failure.status === 412 || failure.status === 428) return { status: "stale" };
		if (failure.status === 404) return { status: "gone", message: `${NOT_SAVED} ${GONE_COPY}` };
		if (wasRefused(failure)) return { status: "failed", message: failedWrite(NOT_SAVED, failure) };
		return replaceAfterLostReply(scoped, variable, etag, body);
	}
}

/**
 * What became of a save whose answer never reached the browser, asked with exactly what was sent. It reads the
 * variable and compares, as an unanswered save does above, and never saves. A save found to have landed refreshes
 * the library's pages, since its own answer, which would have, was lost.
 */
export async function checkReplaceAction(request: z.input<typeof replaceInput>): Promise<ReplaceVariableResult> {
	const parsed = replaceInput.safeParse(request);
	const unsettled = (why: string): ReplaceVariableResult => ({
		status: "unconfirmed",
		message: `${UNCONFIRMED_SAVE} ${why}`,
		again: false
	});
	if (!parsed.success) return unsettled("The request was not understood. Reload the page.");
	const { org, project, variable, etag, body } = parsed.data;
	// The save itself is not sent with an ETag like this.
	if (!isVariableEtag(etag)) return { status: "stale" };
	let scoped: Scoped | string;
	try {
		scoped = await readScope(org, project);
	} catch (error) {
		const failure = toFailure(error);
		return failure.kind === "rejected"
			? unsettled(failure.message)
			: { status: "unconfirmed", message: UNCONFIRMED_SAVE, again: true };
	}
	if (typeof scoped === "string") return unsettled(scoped);
	const result = await replaceAfterLostReply(scoped, variable, etag, body);
	if (result.status === "saved") revalidatePath(`/o/${org}`, "layout");
	return result;
}

async function replaceAfterLostReply(
	scoped: Scoped,
	variable: string,
	etag: string,
	body: { group: string; section: string; settings: Record<string, unknown> }
): Promise<ReplaceVariableResult> {
	try {
		const stored = await readVariable(scoped.scope, scoped.scopeId, variable);
		if (stored.group === body.group && stored.section === body.section && same(stored.settings, body.settings))
			return { status: "saved", variable: stored };
		const sent = revisionOf(etag);
		if (sent !== null && stored.revision > sent + 1) return { status: "stale", unsure: true };
		if (sent !== null && stored.revision > sent) return { status: "stale" };
		return {
			status: "failed",
			message: `${PRODUCT_NAME} did not confirm the save. The variable is unchanged, so nothing was saved. Save again.`
		};
	} catch (error) {
		const failure = apiRequestError(error);
		// It may have been saved before the variable went or the access did, so this does not say that nothing was.
		const why = failure.status === 404 ? GONE_COPY : wasRefused(failure) ? failure.message : null;
		return {
			status: "unconfirmed",
			message: why ? `${UNCONFIRMED_SAVE} ${why}` : UNCONFIRMED_SAVE,
			again: why === null
		};
	}
}
