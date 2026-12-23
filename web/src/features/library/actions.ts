"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { apiRequestError, failedWrite, UNCONFIRMED_CHANGE_COPY, wasRefused } from "@/lib/api/errors";
import { resolveOrg, resolveProject } from "@/lib/api/workspace";
import { PRODUCT_NAME } from "@/lib/brand";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";
import { toFailure } from "@/lib/workspace/result";
import type { Failure } from "@/lib/workspace/types";

import { readProjectLibrary, readVariable } from "./read";
import { namedBlockers } from "./refusals";
import { LEVELS, type Library } from "./schema";
import { type DeleteBlock, isVariableEtag, STALE_COPY, UNIVERSAL_READ_ONLY } from "./variable";
import { deleteVariable } from "./write";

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
		// Anything that is not an Activity Maps or network failure is rethrown there.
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
