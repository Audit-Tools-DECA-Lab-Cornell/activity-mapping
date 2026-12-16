"use server";

import { z } from "zod";

import { resolveProject } from "@/lib/api/workspace";
import { projectAbilities } from "@/lib/workspace/access";
import { toFailure } from "@/lib/workspace/result";
import type { Failure } from "@/lib/workspace/types";

import { readProjectLibrary } from "./read";
import type { Library } from "./schema";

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
