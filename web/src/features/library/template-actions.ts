"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { apiRequestError, failedWrite, type LibraryIssue, wasRefused } from "@/lib/api/errors";
import { resolveOrg, resolveProject } from "@/lib/api/workspace";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";
import { toFailure } from "@/lib/workspace/result";
import type { Failure } from "@/lib/workspace/types";

import { readTemplate, readTemplates } from "./read";
import {
	isTemplateEtag,
	ROUNDS,
	TEMPLATE_DESCRIPTION_MAX,
	TEMPLATE_NAME_MAX,
	TEMPLATE_VARIABLES_MAX,
	type TemplateDetail,
	type TemplateSummary
} from "./template";
import { createTemplate, deleteTemplate, replaceTemplate } from "./write";

/**
 * Form template changes (LIBRARY-UI.md 6.2): organization owners and admins, from the organization's Library page
 * only. Each action checks the role before anything is sent (the API refuses the rest too), makes one change and
 * refreshes the organization's pages, whose New form dialogs list the templates. A refusal says what did not
 * happen; a change that went unanswered is never sent again here: the page reads to learn whether it landed.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const org = z.string().min(1).max(200);
const body = {
	name: z
		.string()
		.max(TEMPLATE_NAME_MAX)
		.refine(value => value.trim() !== ""),
	description: z.string().max(TEMPLATE_DESCRIPTION_MAX),
	round: z.enum(ROUNDS),
	variable_ids: z.array(z.string().regex(UUID)).min(1).max(TEMPLATE_VARIABLES_MAX)
};

const NOT_UNDERSTOOD = "The request was not understood. Reload the page and try again.";
const NOT_OWNER = "Only organization owners and admins can change the organization's form templates.";
const STALE = "This template changed since you opened it. Reload to see the latest.";
const GONE = "This template is no longer in the library, or you can no longer open it.";

export type TemplateSaveResult =
	| { readonly status: "saved"; readonly template: TemplateDetail }
	/** It changed since the page read it (412), or the page's ETag was refused (428). Nothing was saved. */
	| { readonly status: "stale"; readonly message: string }
	/** It is no longer there, or no longer visible (404). Nothing was saved. */
	| { readonly status: "gone"; readonly message: string }
	/** `library_invalid`: the positions the API refused, for the page to name with its library. Nothing was saved. */
	| { readonly status: "invalid"; readonly issues: readonly LibraryIssue[] }
	/** No answer, or a failure on the API's side: the save may have landed, and the page reads to check. */
	| { readonly status: "unconfirmed" }
	| { readonly status: "failed"; readonly message: string };

/** The organization at this address, for an owner or admin only; a sentence when not. */
async function ownerScope(address: string): Promise<string | { readonly id: string }> {
	const ref = await resolveOrg(address);
	if (!ref) return "This organization is no longer there.";
	if (!orgAbilities(ref.role).manage) return NOT_OWNER;
	return { id: ref.id };
}

function saveFailure(nothing: string, error: unknown): TemplateSaveResult {
	const failure = apiRequestError(error);
	if (!wasRefused(failure)) return { status: "unconfirmed" };
	if (failure.status === 412 || failure.status === 428) return { status: "stale", message: `${nothing} ${STALE}` };
	if (failure.status === 404) return { status: "gone", message: `${nothing} ${GONE}` };
	if (failure.code === "library_invalid") return { status: "invalid", issues: failure.libraryIssues };
	return { status: "failed", message: failedWrite(nothing, failure) };
}

function refresh(address: string) {
	// Every page under the organization: its Library pages and each project's Forms page and templates.
	revalidatePath(`/o/${address}`, "layout");
}

/* ── Create ───────────────────────────────────────────────────────────────── */

const createInput = z.object({ org, ...body });

export async function createTemplateAction(request: z.input<typeof createInput>): Promise<TemplateSaveResult> {
	const nothing = "Nothing was saved.";
	const parsed = createInput.safeParse(request);
	if (!parsed.success) return { status: "failed", message: `${nothing} ${NOT_UNDERSTOOD}` };
	const { org: address, ...template } = parsed.data;
	let scope: string | { readonly id: string };
	try {
		scope = await ownerScope(address);
	} catch (error) {
		// Nothing was sent: who may change templates could not be checked.
		return { status: "failed", message: `${nothing} ${apiRequestError(error).message}` };
	}
	if (typeof scope === "string") return { status: "failed", message: `${nothing} ${scope}` };
	try {
		const created = await createTemplate(scope.id, template);
		refresh(address);
		return { status: "saved", template: created };
	} catch (error) {
		return saveFailure(nothing, error);
	}
}

/* ── Replace ──────────────────────────────────────────────────────────────── */

const replaceInput = z.object({
	org,
	template: z.string().regex(UUID),
	etag: z.string().min(1).max(200),
	...body
});

export async function replaceTemplateAction(request: z.input<typeof replaceInput>): Promise<TemplateSaveResult> {
	const nothing = "Nothing was saved.";
	const parsed = replaceInput.safeParse(request);
	if (!parsed.success) return { status: "failed", message: `${nothing} ${NOT_UNDERSTOOD}` };
	const { org: address, template: templateId, etag, ...template } = parsed.data;
	if (!isTemplateEtag(etag)) return { status: "stale", message: `${nothing} ${STALE}` };
	let scope: string | { readonly id: string };
	try {
		scope = await ownerScope(address);
	} catch (error) {
		// Nothing was sent: who may change templates could not be checked.
		return { status: "failed", message: `${nothing} ${apiRequestError(error).message}` };
	}
	if (typeof scope === "string") return { status: "failed", message: `${nothing} ${scope}` };
	try {
		const saved = await replaceTemplate(scope.id, templateId, etag, template);
		refresh(address);
		return { status: "saved", template: saved };
	} catch (error) {
		return saveFailure(nothing, error);
	}
}

/* ── Delete ───────────────────────────────────────────────────────────────── */

const deleteInput = z.object({ org, template: z.string().regex(UUID), etag: z.string().min(1).max(200) });

export type TemplateDeleteResult =
	| { readonly status: "deleted" }
	| { readonly status: "stale"; readonly message: string }
	| { readonly status: "gone"; readonly message: string }
	| { readonly status: "unconfirmed" }
	| { readonly status: "failed"; readonly message: string };

/**
 * Deletes the template if it is still as the page read it. Forms already started from it keep their questions,
 * and no variable is changed (L16). A delete that went unanswered is checked by reading the template again.
 */
export async function deleteTemplateAction(request: z.input<typeof deleteInput>): Promise<TemplateDeleteResult> {
	const nothing = "Nothing was deleted.";
	const parsed = deleteInput.safeParse(request);
	if (!parsed.success) return { status: "failed", message: `${nothing} ${NOT_UNDERSTOOD}` };
	const { org: address, template: templateId, etag } = parsed.data;
	if (!isTemplateEtag(etag)) return { status: "stale", message: `${nothing} ${STALE}` };
	let scope: string | { readonly id: string };
	try {
		scope = await ownerScope(address);
	} catch (error) {
		// Nothing was sent: who may change templates could not be checked.
		return { status: "failed", message: `${nothing} ${apiRequestError(error).message}` };
	}
	if (typeof scope === "string") return { status: "failed", message: `${nothing} ${scope}` };
	try {
		await deleteTemplate(scope.id, templateId, etag);
		refresh(address);
		return { status: "deleted" };
	} catch (error) {
		const failure = apiRequestError(error);
		if (!wasRefused(failure)) return { status: "unconfirmed" };
		if (failure.status === 412 || failure.status === 428)
			return { status: "stale", message: `${nothing} ${STALE}` };
		if (failure.status === 404) return { status: "gone", message: GONE };
		return { status: "failed", message: failedWrite(nothing, failure) };
	}
}

/* ── Reading back ─────────────────────────────────────────────────────────── */

const checkInput = z.object({ org, project: z.string().min(1).max(200).optional(), template: z.string().regex(UUID) });

export type TemplateCheckResult =
	| { readonly status: "present"; readonly template: TemplateDetail }
	| { readonly status: "gone" }
	| { readonly status: "failed"; readonly failure: Failure };

function readFailure(message: string): { readonly status: "failed"; readonly failure: Failure } {
	return { status: "failed", failure: { code: "role_required", kind: "rejected", message } };
}

/** Who may read templates here: a project's managers and viewers, or the organization's owners and admins. */
async function readScope(
	address: string,
	project: string | undefined
): Promise<string | { readonly scope: "project" | "organization"; readonly id: string }> {
	if (project !== undefined) {
		const ref = await resolveProject(address, project);
		if (!ref) return "This project is no longer there.";
		if (!projectAbilities(ref.role).read) return "Only project managers and viewers can open the project library.";
		return { scope: "project", id: ref.id };
	}
	const ref = await resolveOrg(address);
	if (!ref) return "This organization is no longer there.";
	if (!orgAbilities(ref.role).manage) return "Only organization owners and admins can open the organization library.";
	return { scope: "organization", id: ref.id };
}

/**
 * The template as it is stored now. The editor asks after a save or a delete whose answer never came back: only
 * the stored template can say whether that change landed. It changes nothing, so nothing is refreshed.
 */
export async function checkTemplateAction(request: z.input<typeof checkInput>): Promise<TemplateCheckResult> {
	const parsed = checkInput.safeParse(request);
	if (!parsed.success) return readFailure(NOT_UNDERSTOOD);
	try {
		const scope = await readScope(parsed.data.org, parsed.data.project);
		if (typeof scope === "string") return readFailure(scope);
		return { status: "present", template: await readTemplate(scope.scope, scope.id, parsed.data.template) };
	} catch (error) {
		const failure = toFailure(error);
		if (failure.code === "not_found") return { status: "gone" };
		return { status: "failed", failure };
	}
}

export type TemplateListResult =
	| { readonly status: "done"; readonly templates: readonly TemplateSummary[] }
	| { readonly status: "failed"; readonly failure: Failure };

/**
 * Every template the organization's library lists now. The editor asks after a create whose answer never came
 * back, so the manager can see whether a template like theirs is there before saving again; nothing is adopted
 * without them. It changes nothing.
 */
export async function listTemplatesAction(request: { org: string }): Promise<TemplateListResult> {
	const parsed = z.object({ org }).safeParse(request);
	if (!parsed.success) return readFailure(NOT_UNDERSTOOD);
	try {
		const scope = await readScope(parsed.data.org, undefined);
		if (typeof scope === "string") return readFailure(scope);
		return { status: "done", templates: await readTemplates(scope.scope, scope.id) };
	} catch (error) {
		return { status: "failed", failure: toFailure(error) };
	}
}
