"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { type ApiError, apiRequestError } from "@/lib/api/errors";
import {
	createLibraryVariables,
	deleteLibraryVariable,
	type LibraryTarget,
	type LibraryVariableCreate,
	type LibraryVariableReplace,
	replaceLibraryVariable
} from "@/lib/api/mutations";
import { resolveOrg, resolveProject } from "@/lib/api/workspace";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";
import { settle, toFailure } from "@/lib/workspace/result";
import type { Failure, Result } from "@/lib/workspace/types";

import {
	readOrgLibrary,
	readOrgVariable,
	readOrgVariableUsage,
	readProjectLibrary,
	readProjectVariable,
	readProjectVariableUsage
} from "./read";
import {
	type CreatedVariables,
	ETAG,
	type Library,
	SECTIONS,
	UUID,
	type VariableDetail,
	type VariableUsage
} from "./schema";
import { CODE } from "./settings";
import {
	fieldText,
	libraryFailure,
	type LibraryOperation,
	type LibraryWriteFailure,
	refusedBefore,
	roleRefusal
} from "./write-result";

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

/* ── Variable pages (WEB-63) and Save to library (WEB-66) ───────────────────── */

/**
 * A variable's page and Save to library write here (LIBRARY-UI.md 8). Each action reads its input with zod,
 * checks the person's role again before anything is sent (the API decides per variable too), sends one
 * request and never sends it again: a change whose answer is lost may have landed, so the page reads back
 * instead (`readVariableAction`, `readLibraryAction`). After a change every page of the organization is
 * refreshed, since an Organization variable shows in each of its projects. A failure keeps what the API
 * named (`write-result.ts`); the shared form and workspace failures would drop it.
 */

const slug = z.string().min(1).max(200);
const scopeInput = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("project"), org: slug, project: slug }),
	z.object({ kind: z.literal("organization"), org: slug })
]);
const variableInput = z
	.string()
	.regex(UUID)
	.transform(id => id.toLowerCase());
const etagInput = z.string().regex(ETAG);
/** The API checks every setting strictly and refuses the rest (422 `library_invalid`). */
const settingsInput = z.record(z.string(), z.unknown());
const groupInput = z.string().min(1).max(100);
const sectionInput = z.enum(SECTIONS);
const CLIENT_KEY = /^[a-z][a-z0-9_]{0,31}$/;

const itemInput = z
	.object({
		client_key: z.string().regex(CLIENT_KEY),
		level: z.enum(["organization", "project", "site"]),
		site_id: variableInput.optional(),
		// The API's own code rule: a form question's code may start with a digit, which the library refuses.
		code: z.string().regex(CODE),
		group: groupInput,
		section: sectionInput,
		settings: settingsInput
	})
	// A site's variable names its site; any other leaves the key out, never null.
	.refine(item => (item.level === "site") === (item.site_id !== undefined), { path: ["site_id"] });

const createInput = z
	.object({ scope: scopeInput, items: z.array(itemInput).min(1).max(2) })
	// The organization's own library holds Organization variables only.
	.refine(({ scope, items }) => scope.kind === "project" || items.every(item => item.level === "organization"))
	// A pair is saved to one library, and each item is matched to its answer by its own key.
	.refine(({ items }) => items.every(item => item.level === items[0].level && item.site_id === items[0].site_id))
	.refine(({ items }) => new Set(items.map(item => item.client_key)).size === items.length);

const libraryRequest = z.object({ scope: scopeInput });
const variableRequest = libraryRequest.extend({ variable: variableInput });
const replaceInput = variableRequest.extend({
	etag: etagInput,
	body: z.object({ group: groupInput, section: sectionInput, settings: settingsInput })
});
const deleteInput = variableRequest.extend({ etag: etagInput });

type Scope = z.output<typeof scopeInput>;

const NOT_UNDERSTOOD = "The request was not understood. Reload the page and try again.";
const PROJECT_READERS = "Only project managers and viewers can open the project library.";
const ORG_READERS = "Only organization owners and admins can open the organization library.";
const ORG_WRITERS = "Only organization owners and admins can add variables to the Organization library.";

/**
 * Input the action could not read. Field problems it can name go beside their fields, keyed as the API keys
 * its own (`items.0.code`; a change's `group`, not `body.group`), so a screen reads one set of keys.
 */
function notUnderstood(op: LibraryOperation, error: z.ZodError): LibraryWriteFailure {
	const fields: Record<string, string> = {};
	for (const issue of error.issues) {
		const id = (issue.path[0] === "body" ? issue.path.slice(1) : issue.path).join(".");
		const text = fieldText(id);
		if (text && !Object.hasOwn(fields, id)) fields[id] = text;
	}
	const why = Object.keys(fields).length > 0 ? "Check the highlighted fields." : NOT_UNDERSTOOD;
	return { ...refusedBefore(op, "validation_failed", why), fields };
}

type Access =
	| { readonly ok: true; readonly target: LibraryTarget; readonly managesOrganization: boolean }
	| { readonly ok: false; readonly failure: LibraryWriteFailure };

function denied(op: LibraryOperation, code: string, why: string): Access {
	return { ok: false, failure: refusedBefore(op, code, why) };
}

/** A role that cannot send this: readers' own words for a read; for a change, what the API would answer. */
function notAllowed(op: LibraryOperation, readers: string): Access {
	return op === "read" ? denied(op, "role_required", readers) : { ok: false, failure: roleRefusal(op) };
}

/**
 * Who may send this request, from the workspace this page already resolved: readers for a read, and for a
 * change project managers or the organization's owners and admins, as the library gates let them in. A
 * failure here happened before anything was sent, so it is a refusal.
 */
async function access(scope: Scope, op: LibraryOperation): Promise<Access> {
	try {
		if (scope.kind === "organization") {
			const orgRef = await resolveOrg(scope.org);
			if (!orgRef) return denied(op, "not_found", "This organization is no longer there.");
			if (!orgAbilities(orgRef.role).manage) return notAllowed(op, ORG_READERS);
			return { ok: true, target: { kind: "organization", orgId: orgRef.id }, managesOrganization: true };
		}
		const [ref, orgRef] = await Promise.all([resolveProject(scope.org, scope.project), resolveOrg(scope.org)]);
		if (!ref) return denied(op, "not_found", "This project is no longer there.");
		const managesOrganization = orgAbilities(orgRef?.role ?? null).manage;
		const allowed =
			op === "read" ? projectAbilities(ref.role).read : projectAbilities(ref.role).manage || managesOrganization;
		if (!allowed) return notAllowed(op, PROJECT_READERS);
		return { ok: true, target: { kind: "project", projectId: ref.id }, managesOrganization };
	} catch (error) {
		// The workspace could not be read, so nothing was sent: a refusal, in the shared words for why.
		const why = libraryFailure(apiRequestError(error), "read");
		return { ok: false, failure: refusedBefore(op, why.code, why.message) };
	}
}

/** One change, sent once. Every page of the organization is refreshed only after it is known to have landed. */
async function changed<T extends object>(
	scope: Scope,
	op: LibraryOperation,
	target: LibraryTarget,
	send: (target: LibraryTarget) => Promise<T>
): Promise<({ readonly status: "done" } & T) | LibraryWriteFailure> {
	try {
		const done = await send(target);
		revalidatePath(`/o/${scope.org}`, "layout");
		return { status: "done", ...done };
	} catch (error) {
		// Anything that is not an Activity Maps or network failure is rethrown there.
		return libraryFailure(apiRequestError(error), op);
	}
}

/** A read's answer, or the ApiError it failed with. Anything else is rethrown. */
async function attempt<T>(promise: Promise<T>): Promise<{ ok: true; data: T } | { ok: false; error: ApiError }> {
	try {
		return { ok: true, data: await promise };
	} catch (error) {
		return { ok: false, error: apiRequestError(error) };
	}
}

export type VariableReadResult =
	| { readonly status: "done"; readonly detail: VariableDetail; readonly usage: Result<VariableUsage> }
	/** The variable is not in this library: deleted, or never this scope's. */
	| { readonly status: "gone" }
	| { readonly status: "failed"; readonly failure: LibraryWriteFailure };

/**
 * A variable and where it is used, read again: after a change whose answer was lost, or when its usage
 * could not be read. Viewers may read it. The usage may fail on its own; the variable is still shown.
 */
export async function readVariableAction(request: z.input<typeof variableRequest>): Promise<VariableReadResult> {
	const parsed = variableRequest.safeParse(request);
	if (!parsed.success) return { status: "failed", failure: notUnderstood("read", parsed.error) };
	const { scope, variable } = parsed.data;
	const allowed = await access(scope, "read");
	if (!allowed.ok) return { status: "failed", failure: allowed.failure };
	const { target } = allowed;
	const [detail, usage] = await Promise.all([
		attempt(
			target.kind === "project"
				? readProjectVariable(target.projectId, variable)
				: readOrgVariable(target.orgId, variable)
		),
		settle(
			target.kind === "project"
				? readProjectVariableUsage(target.projectId, variable)
				: readOrgVariableUsage(target.orgId, variable)
		)
	]);
	if (detail.ok) return { status: "done", detail: detail.data, usage };
	if (detail.error.status === 404) return { status: "gone" };
	return { status: "failed", failure: libraryFailure(detail.error, "read") };
}

export type LibraryReadResult =
	| { readonly status: "done"; readonly library: Library }
	| { readonly status: "failed"; readonly failure: LibraryWriteFailure };

/**
 * The scoped library read again, so a person can inspect a create whose answer was lost before using what
 * it finds. The form editor keeps `readEditorLibraryAction`.
 */
export async function readLibraryAction(request: z.input<typeof libraryRequest>): Promise<LibraryReadResult> {
	const parsed = libraryRequest.safeParse(request);
	if (!parsed.success) return { status: "failed", failure: notUnderstood("read", parsed.error) };
	const allowed = await access(parsed.data.scope, "read");
	if (!allowed.ok) return { status: "failed", failure: allowed.failure };
	const { target } = allowed;
	try {
		const library =
			target.kind === "project" ? await readProjectLibrary(target.projectId) : await readOrgLibrary(target.orgId);
		return { status: "done", library };
	} catch (error) {
		return { status: "failed", failure: libraryFailure(apiRequestError(error), "read") };
	}
}

export type CreateVariablesResult =
	| { readonly status: "done"; readonly created: CreatedVariables["variables"] }
	| LibraryWriteFailure;

/**
 * One variable, or a question and the parent its display rule needs, saved together or not at all
 * (LIBRARY-UI.md 4.3 "New variable", 5.3). A parent is named by `new:<client_key>`. Each answer row is
 * matched by its key, never by its place.
 */
export async function createVariablesAction(request: z.input<typeof createInput>): Promise<CreateVariablesResult> {
	const parsed = createInput.safeParse(request);
	if (!parsed.success) return notUnderstood("create", parsed.error);
	const { scope, items } = parsed.data;
	const allowed = await access(scope, "create");
	if (!allowed.ok) return allowed.failure;
	// Organization variables are the organization's owners' and admins' to add, from either library page.
	if (items.some(item => item.level === "organization") && !allowed.managesOrganization)
		return refusedBefore("create", "role_required", ORG_WRITERS);
	const sent: LibraryVariableCreate[] = items.map(item => ({
		client_key: item.client_key,
		level: item.level,
		...(item.site_id !== undefined ? { site_id: item.site_id } : {}),
		code: item.code,
		group: item.group,
		section: item.section,
		settings: item.settings as LibraryVariableCreate["settings"]
	}));
	return changed(scope, "create", allowed.target, async target => ({
		created: (await createLibraryVariables(target, sent)).variables
	}));
}

export type ReplaceVariableResult = { readonly status: "done"; readonly detail: VariableDetail } | LibraryWriteFailure;

/**
 * Replaces a variable's group, form section and settings at the revision the page loaded. Only the answer
 * replaces the page's copy and its ETag; a refusal leaves both as they were.
 */
export async function replaceVariableAction(request: z.input<typeof replaceInput>): Promise<ReplaceVariableResult> {
	const parsed = replaceInput.safeParse(request);
	if (!parsed.success) return notUnderstood("replace", parsed.error);
	const { scope, variable, etag, body } = parsed.data;
	const allowed = await access(scope, "replace");
	if (!allowed.ok) return allowed.failure;
	const sent: LibraryVariableReplace = {
		group: body.group,
		section: body.section,
		settings: body.settings as LibraryVariableReplace["settings"]
	};
	return changed(scope, "replace", allowed.target, async target => ({
		detail: await replaceLibraryVariable(target, variable, sent, etag)
	}));
}

export type DeleteVariableResult = { readonly status: "done" } | LibraryWriteFailure;

/**
 * Deletes a variable at the revision the page loaded, with no body. Another variable that needs it is a
 * refusal naming it; an empty usage list never proves it can go.
 */
export async function deleteVariableAction(request: z.input<typeof deleteInput>): Promise<DeleteVariableResult> {
	const parsed = deleteInput.safeParse(request);
	if (!parsed.success) return notUnderstood("delete", parsed.error);
	const { scope, variable, etag } = parsed.data;
	const allowed = await access(scope, "delete");
	if (!allowed.ok) return allowed.failure;
	return changed(scope, "delete", allowed.target, async target => {
		await deleteLibraryVariable(target, variable, etag);
		return {};
	});
}
