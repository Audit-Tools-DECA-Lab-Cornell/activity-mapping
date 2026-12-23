"use client";

import { type RefObject, useMemo, useRef } from "react";

import { Button } from "@/components/contour/Button";
import { Note } from "@/components/contour/Note";
import { useToast } from "@/components/contour/Toast";

import type { RawDefinition, RawQuestion } from "../forms/raw";
import { createVariablesAction } from "./actions";
import { levelChoices, saveRefusal } from "./authoring";
import { LEVEL_LABEL, sortedSites } from "./model";
import type { LinkedVariable, LostSave } from "./save-to-library";
import { type CreateOutcome, SaveToLibraryDialog } from "./SaveToLibraryDialog";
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
	lost,
	orgManager,
	open,
	sourceLine,
	onOpen,
	onClose,
	onRetry,
	onLinked,
	onLost
}: {
	org: string;
	project: string;
	question: RawQuestion;
	raw: RawDefinition;
	load: LibraryLoad;
	/** This question's earlier save whose answer never came back. */
	lost: LostSave | null;
	orgManager: boolean;
	open: boolean;
	/** The source line that takes this button's place once the question is saved, for focus to go to. */
	sourceLine: RefObject<HTMLElement | null>;
	onOpen: () => void;
	onClose: () => void;
	onRetry: () => void;
	/** Puts the sources on the form's questions. False when the form was left before the library answered. */
	onLinked: (linked: readonly LinkedVariable[]) => boolean;
	onLost: (lost: LostSave) => void;
}) {
	const toast = useToast();
	const opener = useRef<HTMLButtonElement>(null);
	const library = load.status === "done" ? load.library : null;
	const byId = useMemo(
		() => new Map(library?.variables.map(entry => [entry.variable.id, entry.variable] as const)),
		[library]
	);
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

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="type-small text-ink-2">
					{lost ? "Its last save to the library was not confirmed." : "This question is not in a library."}
				</p>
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
			{open && load.status === "done" && choices.length > 0 && (
				<SaveToLibraryDialog
					key={question.id}
					question={question}
					raw={raw}
					load={load}
					choices={choices}
					create={create}
					onLinked={linked => {
						const kept = onLinked(linked);
						const saved = linked.find(each => each.questionId === question.id)?.variable;
						if (saved)
							toast({
								title: `${saved.code} is in the ${LEVEL_LABEL[saved.level]} library`,
								description: kept
									? "Save the draft to keep its source on this question."
									: "You left the form before the library answered, so the question there is not linked to it.",
								tone: "saved"
							});
					}}
					lost={lost}
					onLost={onLost}
					onCheck={onRetry}
					open
					returnFocus={() => opener.current ?? sourceLine.current}
					onOpenChange={next => {
						if (!next) onClose();
					}}
				/>
			)}
		</div>
	);
}
