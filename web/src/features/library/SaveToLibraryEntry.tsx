"use client";

import { useMemo, useRef } from "react";

import { Button } from "@/components/contour/Button";
import { Note } from "@/components/contour/Note";
import { useToast } from "@/components/contour/Toast";
import type { LibrarySource } from "@/lib/forms";

import type { RawDefinition, RawQuestion } from "../forms/raw";
import { createVariablesAction, readEditorLibraryAction } from "./actions";
import { levelChoices, saveRefusal } from "./authoring";
import { LEVEL_LABEL, sortedSites } from "./model";
import { type CreateOutcome, SaveToLibraryDialog } from "./SaveToLibraryDialog";
import type { LibraryVariable } from "./schema";
import { type LibraryLoad, retryHelps } from "./source";

/**
 * "Save to library" in Question settings (LIBRARY-UI.md 5.3), for a manager on an editable draft and a question
 * that is not a library copy. It uses the editor's one library read for the levels, groups, taken codes and the
 * question's parents, and the library's create for the one or two variables. The draft itself is not saved here:
 * the question gains its source tag, and the draft shows unsaved until the manager saves it.
 */
export function SaveToLibraryEntry({
	org,
	project,
	question,
	raw,
	load,
	orgManager,
	open,
	onOpen,
	onClose,
	onRetry,
	onTagged
}: {
	org: string;
	project: string;
	question: RawQuestion;
	raw: RawDefinition;
	load: LibraryLoad;
	orgManager: boolean;
	open: boolean;
	onOpen: () => void;
	onClose: () => void;
	onRetry: () => void;
	onTagged: (tags: ReadonlyMap<string, LibrarySource>) => void;
}) {
	const toast = useToast();
	const opener = useRef<HTMLButtonElement>(null);
	const library = load.status === "done" ? load.library : null;
	const variables = useMemo(() => library?.variables.map(entry => entry.variable) ?? [], [library]);
	const byId = useMemo(() => new Map(variables.map(variable => [variable.id, variable])), [variables]);
	const choices = useMemo(
		() =>
			library ? levelChoices("project", { projectManager: true, orgManager }, sortedSites(library.sites)) : [],
		[library, orgManager]
	);

	async function create(items: Parameters<typeof createVariablesAction>[0]["items"]): Promise<CreateOutcome> {
		const result = await createVariablesAction({ org, project, items });
		switch (result.status) {
			case "created":
				return {
					status: "created",
					variables: new Map(result.variables.map(entry => [entry.clientKey, entry.variable]))
				};
			case "refused":
				return { status: "refused", refusal: saveRefusal(result.refusal, byId) };
			case "failed":
				return { status: "failed", message: result.message };
			case "unconfirmed":
				return { status: "unconfirmed" };
		}
	}

	async function reread(): Promise<readonly LibraryVariable[] | null> {
		const read = await readEditorLibraryAction({ org, project });
		return read.status === "done" ? read.library.variables.map(entry => entry.variable) : null;
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="type-small text-ink-2">This question is not in a library.</p>
				<Button
					ref={opener}
					variant="outline"
					size="sm"
					icon="book-open"
					busy={open && load.status === "loading"}
					busyLabel="Reading the library…"
					onClick={onOpen}>
					Save to library
				</Button>
			</div>
			{open && load.status === "failed" && (
				<Note tone="attention" live="polite">
					<span className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
						<span>
							Couldn&rsquo;t read the library, so nothing can be saved to it yet. {load.failure.message}
						</span>
						{retryHelps(load.failure) && (
							<Button variant="outline" size="sm" icon="rotate-cw" onClick={onRetry}>
								Try again
							</Button>
						)}
					</span>
				</Note>
			)}
			{open && library && choices.length > 0 && (
				<SaveToLibraryDialog
					key={question.id}
					question={question}
					raw={raw}
					variables={variables}
					choices={choices}
					create={create}
					reread={reread}
					onTagged={tags => {
						onTagged(tags);
						const saved = tags.get(question.id);
						if (saved)
							toast({
								title: `${saved.code} is in the ${LEVEL_LABEL[saved.level]} library`,
								description: "Save the draft to keep its source on this question.",
								tone: "saved"
							});
					}}
					open
					returnFocus={opener}
					onOpenChange={next => {
						if (!next) onClose();
					}}
				/>
			)}
		</div>
	);
}
