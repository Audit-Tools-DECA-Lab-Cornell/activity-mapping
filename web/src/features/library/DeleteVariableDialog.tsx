"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Mono } from "@/components/contour/Mono";
import { TextLink } from "@/components/contour/TextLink";
import { useToast } from "@/components/contour/Toast";
import { ActionNote } from "@/features/forms/ActionNote";
import type { FormActionFailure } from "@/features/forms/result";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { UNCONFIRMED_CHANGE_COPY } from "@/lib/api/errors";
import { PRODUCT_NAME } from "@/lib/brand";
import { useHere } from "@/lib/useHere";

import { checkVariableAction, deleteVariableAction, type DeleteVariableResult } from "./actions";
import type { Level, LibrarySite } from "./schema";
import { templatePageHref } from "./template";
import {
	DELETE_DETAILS_IN_DIALOG,
	DELETE_ON_ITS_WAY,
	type DeleteBlock,
	deleteBlock,
	FORMS_KEEP_COPY,
	libraryHref,
	type LibraryPlace,
	linkLevel,
	opensHere,
	rulesFirst,
	TEMPLATES_FIRST,
	variablePageHref
} from "./variable";

const NOTHING = "Nothing was deleted.";

type Shown =
	| { readonly kind: "ask" }
	| { readonly kind: "blocked"; readonly block: DeleteBlock }
	| { readonly kind: "gone"; readonly message: string }
	| { readonly kind: "failed"; readonly failure: FormActionFailure };

/**
 * Delete a variable (LIBRARY-UI.md 4.3). The dialog says that forms keep their copy (L11). When a template lists
 * the variable, or another variable's display rule needs it, it lists them and offers no delete button: the
 * usage the page read says so first, and a refusal from the library can say so too, with the complete list.
 * A stale page is refused, and the dialog offers a reload; a delete whose answer was lost is checked by
 * reading the variable again, never by deleting again. The dialog can always be closed, a delete on its way
 * included: what that delete ends in is then said in a toast, and kept for when the dialog opens again. An answer
 * that comes once the page is gone is only said.
 */
export function DeleteVariableDialog({
	place,
	variable,
	projectId,
	sites,
	known
}: {
	place: LibraryPlace;
	/** The project's id on a project's page, to tell its own variables from another project's; null otherwise. */
	projectId: string | null;
	variable: { readonly id: string; readonly code: string; readonly level: Level; readonly etag: string };
	sites: readonly LibrarySite[];
	/** What the page's usage read says stops a delete. A refusal may name more. */
	known: DeleteBlock;
}) {
	const router = useRouter();
	const toast = useToast();
	const [open, setOpen] = useState(false);
	const [shown, setShown] = useState<Shown>({ kind: "ask" });
	// Its own state and no transition: React holds every navigation until a transition's request is answered.
	const [deleting, setDeleting] = useState(false);
	const here = useHere();
	// Whether the dialog is open now, for a delete that answers after it was closed.
	const openNow = useRef(open);
	useEffect(() => {
		openNow.current = open;
	}, [open]);
	const block = shown.kind === "blocked" ? shown.block : deleteBlock(known);
	const address = {
		org: place.org,
		...(place.scope === "project" ? { project: place.project } : {}),
		variable: variable.id
	};

	/** What became of the delete: in the dialog while it is open on this page, otherwise in a toast as well. */
	function tell(next: Shown) {
		setShown(next);
		if (here.current && openNow.current) return;
		const message =
			next.kind === "failed"
				? next.failure.message
				: next.kind === "gone"
					? next.message
					: next.kind === "blocked"
						? `${NOTHING} Other entries in the library still need ${variable.code}.`
						: null;
		if (message)
			toast({
				title: message,
				description: here.current ? DELETE_DETAILS_IN_DIALOG : undefined,
				tone: "attention",
				duration: 10_000
			});
	}

	function show(result: DeleteVariableResult) {
		switch (result.status) {
			case "deleted":
				setOpen(false);
				toast({ title: `${variable.code} is deleted`, description: FORMS_KEEP_COPY, tone: "saved" });
				if (here.current) router.replace(libraryHref(place));
				return;
			case "in-use":
				tell({ kind: "blocked", block: result.block });
				return;
			case "stale":
				tell({ kind: "failed", failure: { status: "failed", message: result.message, conflict: true } });
				return;
			case "gone":
				tell({ kind: "gone", message: result.message });
				return;
			case "failed":
				// A refusal that needs a reload (blockers it did not name) offers Reload, never Delete again.
				tell({
					kind: "failed",
					failure: { status: "failed", message: result.message, conflict: result.reload === true }
				});
		}
	}

	async function remove() {
		setDeleting(true);
		try {
			let result: DeleteVariableResult;
			try {
				result = await deleteVariableAction({ ...address, level: variable.level, etag: variable.etag });
			} catch (error) {
				const cause = causeOf(error);
				// Known not to have run: Activity Mapper was updated, or the sign-in had ended.
				if (cause !== "unknown")
					return tell({
						kind: "failed",
						failure: { status: "failed", message: rejectionCopy(cause, "reload", NOTHING) }
					});
				return tell(await afterLostCall());
			}
			show(result);
		} finally {
			setDeleting(false);
		}
	}

	/** The delete's own answer never came back: only the library can say whether it landed. */
	async function afterLostCall(): Promise<Shown> {
		try {
			const check = await checkVariableAction(address);
			if (check.status === "gone")
				return {
					kind: "gone",
					message: `${PRODUCT_NAME} did not confirm the delete, and the variable is no longer in the library.`
				};
			if (check.status === "present")
				return {
					kind: "failed",
					failure: {
						status: "failed",
						message: `${PRODUCT_NAME} did not confirm the delete. The variable is still in the library, so nothing was deleted. Try again.`,
						// A different revision means someone saved meanwhile: the page must be read again first.
						conflict: check.etag !== variable.etag
					}
				};
		} catch {
			// The check was lost too: say what is known, which is nothing.
		}
		return { kind: "failed", failure: { status: "failed", message: UNCONFIRMED_CHANGE_COPY } };
	}

	const asking = shown.kind === "ask" || shown.kind === "failed";
	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				setOpen(next);
				// Closed while a delete is on its way: what it ends in is said when it answers, and kept for reopening.
				if (!next && !deleting) setShown({ kind: "ask" });
			}}
			className="wrap-anywhere"
			title={`Delete ${variable.code}?`}
			description={
				block
					? "It cannot be deleted while something in the library needs it."
					: shown.kind === "gone"
						? undefined
						: "The variable leaves the library for good. This cannot be undone."
			}
			trigger={
				<Button variant="danger" icon="trash-2">
					Delete variable
				</Button>
			}
			footer={
				// Nothing to retry: something needs it, it is gone, or the page must be read again first (stale).
				block || shown.kind === "gone" || (shown.kind === "failed" && shown.failure.conflict) ? (
					<DialogClose asChild>
						<Button variant="outline">Close</Button>
					</DialogClose>
				) : (
					<>
						<DialogClose asChild>
							{/* A sent delete cannot be called back: while it is on its way this only closes the dialog. */}
							<Button variant="outline">{deleting ? "Close" : "Keep it"}</Button>
						</DialogClose>
						<Button
							variant="danger-solid"
							icon="trash-2"
							busy={deleting}
							busyLabel="Deleting…"
							onClick={() => void remove()}>
							Delete variable
						</Button>
					</>
				)
			}>
			{block ? (
				<BlockList place={place} projectId={projectId} block={block} sites={sites} />
			) : shown.kind === "gone" ? (
				<div className="flex flex-col gap-3">
					<p className="type-body text-ink">{shown.message}</p>
					<TextLink href={libraryHref(place)} arrow="right">
						Back to the library
					</TextLink>
				</div>
			) : (
				asking && (
					<div className="flex flex-col gap-4">
						<p className="type-body text-ink">{FORMS_KEEP_COPY}</p>
						{deleting && (
							<p role="status" className="type-small text-ink-2">
								{DELETE_ON_ITS_WAY}
							</p>
						)}
						<ActionNote
							failure={shown.kind === "failed" ? shown.failure : null}
							onReload={() => {
								setOpen(false);
								setShown({ kind: "ask" });
								router.refresh();
							}}
						/>
					</div>
				)
			)}
		</Dialog>
	);
}

/** The templates and variables that need this one, each named; the way forward is to change them first. */
function BlockList({
	place,
	projectId,
	block,
	sites
}: {
	place: LibraryPlace;
	projectId: string | null;
	block: DeleteBlock;
	sites: readonly LibrarySite[];
}) {
	return (
		<div className="flex flex-col gap-5">
			{block.templates.length > 0 && (
				<div className="flex flex-col gap-2">
					<p className="type-body font-semibold text-ink">{TEMPLATES_FIRST}</p>
					<ul className="flex flex-col gap-1">
						{block.templates.map(template => (
							<li key={template.id} className="type-body text-ink">
								<TextLink tone="ink" href={templatePageHref(place, template.id)}>
									{template.name}
								</TextLink>{" "}
								<span className="type-small text-ink-2">
									· {template.level === "universal" ? "Universal" : "Organization"} template
								</span>
							</li>
						))}
					</ul>
				</div>
			)}
			{block.variables.length > 0 && (
				<div className="flex flex-col gap-2">
					<p className="type-body font-semibold text-ink">{rulesFirst(block.variables)}</p>
					<ul className="flex flex-col gap-1">
						{block.variables.map(variable => (
							<li key={variable.id} className="flex flex-wrap items-baseline gap-x-3">
								{opensHere(place, projectId, variable) ? (
									<TextLink tone="ink" href={variablePageHref(place, variable.id)}>
										<Mono>{variable.code}</Mono> {variable.label}
									</TextLink>
								) : (
									<span className="type-body text-ink">
										<Mono>{variable.code}</Mono> {variable.label}
									</span>
								)}
								<span className="type-small text-ink-2">
									{opensHere(place, projectId, variable)
										? linkLevel(variable, sites)
										: `${linkLevel(variable, sites)} · another project`}
								</span>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
