"use server";

import { z } from "zod";

import { resolveProject } from "@/lib/api/workspace";
import { projectAbilities } from "@/lib/workspace/access";
import { toFailure } from "@/lib/workspace/result";
import type { Failure } from "@/lib/workspace/types";

import { readProjectLibrary } from "./read";
import type { Library } from "./schema";

/**
 * The library as the form editor's "Add from library" reads it (WEB-73): the project's own scoped read, the
 * one its Library page makes, asked when a manager first opens the picker and kept for the rest of the
 * editing session. Only a project manager can add questions, so the role is checked before the read is
 * sent (the API checks access too). It changes nothing, so no page is refreshed.
 */

const input = z.object({ org: z.string().min(1).max(200), project: z.string().min(1).max(200) });

export type DraftLibraryResult =
	| { readonly status: "done"; readonly library: Library }
	| { readonly status: "failed"; readonly failure: Failure };

function failed(code: string, message: string): DraftLibraryResult {
	return { status: "failed", failure: { code, kind: "rejected", message } };
}

export async function readDraftLibraryAction(request: z.input<typeof input>): Promise<DraftLibraryResult> {
	const parsed = input.safeParse(request);
	if (!parsed.success) return failed("bad_request", "The request was not understood. Reload the page and try again.");
	try {
		const ref = await resolveProject(parsed.data.org, parsed.data.project);
		if (!ref) return failed("not_found", "This project is no longer there.");
		if (!projectAbilities(ref.role).manage)
			return failed("role_required", "Only project managers can add questions from the library.");
		return { status: "done", library: await readProjectLibrary(ref.id) };
	} catch (error) {
		// Anything that is not an Activity Maps or network failure is rethrown there.
		return { status: "failed", failure: toFailure(error) };
	}
}
