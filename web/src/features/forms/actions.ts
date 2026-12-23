"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { apiRequestError } from "@/lib/api/errors";
import {
	createDraft,
	createForm,
	createFormFromTemplate,
	discardDraft,
	publishVersion,
	retireVersion,
	saveDraft
} from "@/lib/api/mutations";
import type { VersionState } from "@/lib/api/types";
import { getFormVersion, resolveProject } from "@/lib/api/workspace";
import { projectAbilities } from "@/lib/workspace/access";

import { failedChange, type FormActionFailure, type FormActionResult } from "./result";
import { blankDefinition, FORM_CODE_PATTERN, NAME_LIMIT } from "./starter";

/**
 * Form changes. Each action finds the project from its web address, stops a person who is not a manager
 * before anything is sent (the API refuses them too), makes one change and refreshes the project's pages.
 * A failure says what did not happen and why; nothing here turns an API failure into success.
 */

const place = { org: z.string().min(1).max(200), project: z.string().min(1).max(200) };
const versionCode = z.string().min(1).max(100);
const definition = z.record(z.string(), z.unknown());

const NOT_MANAGER = "Only project managers can change forms.";

/** Runs `work` for the project at this address, for a manager only, and refreshes the project's pages. */
async function asManager<T extends object>(
	org: string,
	project: string,
	nothing: string,
	work: (projectId: string) => Promise<T>
): Promise<FormActionResult<T>> {
	try {
		const ref = await resolveProject(org, project);
		if (!ref) return { status: "failed", message: `${nothing} This project is no longer there.` };
		if (!projectAbilities(ref.role).manage) return { status: "failed", message: `${nothing} ${NOT_MANAGER}` };
		const done = await work(ref.id);
		revalidatePath(`/o/${org}/p/${project}`, "layout");
		return { status: "done", ...done };
	} catch (error) {
		// Anything that is not an Activity Mapper or network failure is rethrown there.
		return failedChange(nothing, error);
	}
}

function refused(nothing: string): FormActionFailure {
	return { status: "failed", message: `${nothing} The request was not understood. Reload the page and try again.` };
}

/* ── New form ─────────────────────────────────────────────────────────────── */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const newFormInput = z.object({
	...place,
	/** Blank, or a library template the project can see (LIBRARY-UI.md 6.3). */
	start: z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("blank") }),
		z.object({ kind: z.literal("template"), id: z.string().regex(UUID) })
	]),
	code: z.string().regex(FORM_CODE_PATTERN),
	name: z.string().trim().min(1).max(NAME_LIMIT)
});

const TEMPLATE_GONE =
	"This form template is no longer available here. It may have been deleted. Choose another, or start blank.";
const TEMPLATE_INVALID =
	"This form template's variables no longer make a form that passes the form checks. Ask an organization owner or admin to check the template, or choose another.";

/**
 * A new form, blank or from a library template; the answer is its first draft, which the screen opens. From a
 * template only its identity is sent: the API copies its variables as they are at that moment (C5), so a dialog
 * left open for an hour still starts from the library as it is now.
 */
export async function createFormAction(
	input: z.input<typeof newFormInput>
): Promise<FormActionResult<{ version: string }>> {
	const nothing = "Nothing was created.";
	const parsed = newFormInput.safeParse(input);
	if (!parsed.success) return refused(nothing);
	const { org, project, start, code, name } = parsed.data;
	let templateRefusal: string | null = null;
	const result = await asManager(org, project, nothing, async projectId => {
		try {
			const draft =
				start.kind === "template"
					? await createFormFromTemplate(projectId, { code, name, templateId: start.id })
					: await createForm(projectId, { code, name, definition: blankDefinition(code, name) });
			return { version: draft.code };
		} catch (error) {
			// The template's own refusals get their own sentences; the rest are said as for any form change.
			const failure = apiRequestError(error);
			if (start.kind === "template" && failure.status === 404) templateRefusal = TEMPLATE_GONE;
			if (start.kind === "template" && failure.code === "library_invalid") templateRefusal = TEMPLATE_INVALID;
			throw failure;
		}
	});
	if (result.status === "failed" && templateRefusal)
		return { status: "failed", message: `${nothing} ${templateRefusal}` };
	// A code already in use is the one conflict a new form can meet: say so next to the code.
	if (result.status === "failed" && result.conflict)
		return {
			status: "failed",
			message: `${nothing} This project already has a form with the code ${code}.`,
			fields: { code: "This project already has a form with this code." }
		};
	return result;
}

/* ── Versions ─────────────────────────────────────────────────────────────── */

const startDraftInput = z.object({
	...place,
	form: z.string().min(1).max(100),
	/** Copy this version instead of the form's newest. */
	from: versionCode.optional()
});

/** The form's next version as a draft: a copy of its newest version, or of `from`. */
export async function startDraftAction(
	input: z.input<typeof startDraftInput>
): Promise<FormActionResult<{ version: string }>> {
	const nothing = "Nothing was started.";
	const parsed = startDraftInput.safeParse(input);
	if (!parsed.success) return refused(nothing);
	const { org, project, form, from } = parsed.data;
	return asManager(org, project, nothing, async projectId => {
		const source = from ? (await getFormVersion(projectId, from)).definition : undefined;
		const draft = await createDraft(projectId, form, source);
		return { version: draft.code };
	});
}

const conditionalVersionInput = z.object({ ...place, version: versionCode, etag: z.string().min(1).max(200) });
const saveDraftInput = conditionalVersionInput.extend({ definition });

/** Replaces the draft's definition with the editor's. A refused definition comes back with its problems. */
export async function saveDraftAction(
	input: z.input<typeof saveDraftInput>
): Promise<FormActionResult<{ etag: string; revision: number }>> {
	const nothing = "Nothing was saved.";
	const parsed = saveDraftInput.safeParse(input);
	if (!parsed.success) return refused(nothing);
	const { org, project, version, etag, definition: body } = parsed.data;
	return asManager(org, project, nothing, async projectId => {
		const saved = await saveDraft(projectId, version, body, etag);
		return { etag: saved.etag, revision: saved.revision };
	});
}

const versionInput = z.object({ ...place, version: versionCode });

export async function discardDraftAction(input: z.input<typeof conditionalVersionInput>): Promise<FormActionResult> {
	const nothing = "Nothing was discarded.";
	const parsed = conditionalVersionInput.safeParse(input);
	if (!parsed.success) return refused(nothing);
	const { org, project, version, etag } = parsed.data;
	return asManager(org, project, nothing, async projectId => {
		await discardDraft(projectId, version, etag);
		return {};
	});
}

export async function publishVersionAction(input: z.input<typeof conditionalVersionInput>): Promise<FormActionResult> {
	const nothing = "Nothing was published.";
	const parsed = conditionalVersionInput.safeParse(input);
	if (!parsed.success) return refused(nothing);
	const { org, project, version, etag } = parsed.data;
	return asManager(org, project, nothing, async projectId => {
		await publishVersion(projectId, version, etag);
		return {};
	});
}

export async function retireVersionAction(input: z.input<typeof versionInput>): Promise<FormActionResult> {
	const nothing = "Nothing was retired.";
	const parsed = versionInput.safeParse(input);
	if (!parsed.success) return refused(nothing);
	const { org, project, version } = parsed.data;
	return asManager(org, project, nothing, async projectId => {
		await retireVersion(projectId, version);
		return {};
	});
}

const readDraftInput = z.object({ ...place, version: versionCode });

/**
 * The draft as it is stored now. The editor asks when a Save met a refusal after an earlier Save whose
 * reply never arrived: only the stored content can say whether that earlier Save landed. It changes
 * nothing, so it does not refresh the project's pages under the editor.
 */
export async function readDraftAction(
	input: z.input<typeof readDraftInput>
): Promise<FormActionResult<{ etag: string; state: VersionState; definition: Record<string, unknown> }>> {
	const nothing = "The draft could not be read.";
	const parsed = readDraftInput.safeParse(input);
	if (!parsed.success) return refused(nothing);
	const { org, project, version } = parsed.data;
	try {
		const ref = await resolveProject(org, project);
		if (!ref) return { status: "failed", message: `${nothing} This project is no longer there.` };
		if (!projectAbilities(ref.role).manage) return { status: "failed", message: `${nothing} ${NOT_MANAGER}` };
		const stored = await getFormVersion(ref.id, version);
		return { status: "done", etag: stored.etag, state: stored.state, definition: stored.definition };
	} catch (error) {
		return failedChange(nothing, error);
	}
}
