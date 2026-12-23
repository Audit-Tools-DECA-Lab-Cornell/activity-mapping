"use client";

import { useCallback, useRef, useState } from "react";

import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import type { Failure } from "@/lib/workspace/types";

import { readEditorLibraryAction } from "./actions";
import type { LibraryVariable } from "./schema";
import type { LibraryLoad } from "./source";

export type EditorLibrary = {
	readonly load: LibraryLoad;
	/**
	 * Reads the library if it has not been read yet: once per page. With `retry`, also when the last read
	 * failed or the read again after a save did, as opening "Add from library" does; a source line waits for
	 * its own "Try again" instead.
	 */
	readonly ensure: (options?: { readonly retry?: boolean }) => void;
	/** Reads it again now: "Try again". */
	readonly refresh: () => void;
	/** Reads it again if it has been read: after a save that can change how many saved forms use a variable. */
	readonly refreshIfRead: () => void;
	/**
	 * Adds variables this page has just created to the list on screen, as no saved form uses yet, so a source
	 * line and the next Save to library know them before the read again answers. A later read replaces them.
	 */
	readonly adopt: (variables: readonly LibraryVariable[]) => void;
};

function unanswered(error: unknown): Failure {
	// The call never came back (offline, signed out, an older page): the draft and its edits stay.
	const cause = causeOf(error);
	const message = rejectionCopy(cause, "read", "").replace(/\s+/g, " ").trim();
	// A page older than Activity Maps needs a reload, so trying again here cannot help.
	return { code: "unknown", kind: cause === "updated" ? "rejected" : "retry", message };
}

/**
 * The draft editor's one library read, shared by "Add from library" and the source lines. A later read
 * replaces an earlier one still on its way, so an answer that predates a save never overwrites one after it.
 */
export function useEditorLibrary(org: string, project: string): EditorLibrary {
	const [load, setLoad] = useState<LibraryLoad>({ status: "idle" });
	const current = useRef<LibraryLoad>(load);
	const generation = useRef(0);

	const read = useCallback(async () => {
		const mine = ++generation.current;
		const set = (next: LibraryLoad) => {
			if (mine !== generation.current) return;
			current.current = next;
			setLoad(next);
		};
		const before = current.current;
		// A list already on screen stays while it is read again; only its counts wait.
		set(
			before.status === "done"
				? { status: "done", library: before.library, refreshing: true }
				: { status: "loading" }
		);
		let result: Awaited<ReturnType<typeof readEditorLibraryAction>>;
		try {
			result = await readEditorLibraryAction({ org, project });
		} catch (error) {
			result = { status: "failed", failure: unanswered(error) };
		}
		if (result.status === "done") return set({ status: "done", library: result.library });
		set(
			before.status === "done"
				? { status: "done", library: before.library, refreshFailure: result.failure }
				: { status: "failed", failure: result.failure }
		);
	}, [org, project]);

	const ensure = useCallback(
		(options?: { readonly retry?: boolean }) => {
			const now = current.current;
			const failed = now.status === "failed" || (now.status === "done" && now.refreshFailure !== undefined);
			if (now.status === "idle" || (options?.retry && failed)) void read();
		},
		[read]
	);

	const refresh = useCallback(() => void read(), [read]);

	const refreshIfRead = useCallback(() => {
		if (current.current.status !== "idle") void read();
	}, [read]);

	const adopt = useCallback((variables: readonly LibraryVariable[]) => {
		const now = current.current;
		if (now.status !== "done") return;
		const known = new Set(now.library.variables.map(({ variable }) => variable.id.toLowerCase()));
		const added = variables
			.filter(variable => !known.has(variable.id.toLowerCase()))
			// The person who just created it may change it; the read again says so for certain.
			.map(variable => ({ variable, used_in_forms: 0, can_edit: true }));
		if (added.length === 0) return;
		const next: LibraryLoad = {
			...now,
			library: { ...now.library, variables: [...now.library.variables, ...added] }
		};
		current.current = next;
		setLoad(next);
	}, []);

	return { load, ensure, refresh, refreshIfRead, adopt };
}
