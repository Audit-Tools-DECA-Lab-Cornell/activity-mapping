"use client";

import { useState, useTransition } from "react";

import { Button, ButtonLink } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Note } from "@/components/contour/Note";
import { TextLink } from "@/components/contour/TextLink";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { UNCONFIRMED_CHANGE_COPY } from "@/lib/api/errors";
import type { Result } from "@/lib/workspace/types";

import { deleteVariableAction, type VariableReadResult } from "./actions";
import type { Library, VariableDetail, VariableLink, VariableUsage } from "./schema";
import { blockerText, GONE_COPY, type LibraryWriteFailure } from "./write-result";

/**
 * Delete, behind a confirm dialog (LIBRARY-UI.md 4.3). The usage read decides what the dialog first offers: a
 * variable that others still need has no delete button, only what to change first. An empty list is not proof,
 * since the API checks variables the person cannot open too, so a refusal after confirming switches the dialog
 * to the variables it names. Focus returns to the Delete button when the dialog closes.
 */

export type LibraryActionScope = Parameters<typeof deleteVariableAction>[0]["scope"];

/** The 412 sentence for a delete, as `libraryFailure` words it; also what a lost reply finds when someone else changed it. */
const DELETE_STALE = "This variable changed since you opened it. Nothing was deleted. Reload to see the latest.";
/** A lost reply, read back: the variable is still at the revision that was sent. */
const NOT_CONFIRMED = "Activity Maps could not confirm the delete. The variable is still in the library.";

type Phase =
	| { readonly kind: "ready" }
	/** The API refused, naming the variables that still need this one. */
	| { readonly kind: "blocked"; readonly failure: LibraryWriteFailure; readonly links: readonly VariableLink[] }
	/**
	 * Refused with words only. `reload` offers to read the variable again: `stay` then offers the dialog again
	 * (a missing revision, or blockers the usage may now name); `close` shows the page with the latest revision
	 * first, so the person sees what changed before choosing to delete it.
	 */
	| { readonly kind: "refused"; readonly message: string; readonly reload: "stay" | "close" | null }
	| { readonly kind: "gone" }
	/** A lost reply that left the variable as it was: deleting again is a deliberate choice. */
	| { readonly kind: "not-confirmed" }
	/** A lost reply that could not be read back either. */
	| { readonly kind: "unknown"; readonly etag: string }
	| { readonly kind: "rejected"; readonly message: string };

export type DeleteVariableDialogProps = {
	scope: LibraryActionScope;
	/** The variable as the page last read it: its ETag is the one sent. */
	detail: VariableDetail;
	usage: Result<VariableUsage>;
	library: Library;
	/** The project the page is in; null on the organization's page. */
	projectId: string | null;
	libraryHref: string;
	variableHref: (id: string) => string;
	/**
	 * Reads the variable and its usage again; the page adopts what it can. Null when the call itself failed. A
	 * variable found gone is the dialog's to say while it is open (`onGone` follows when it closes).
	 */
	onReread: () => Promise<VariableReadResult | null>;
	onDeleted: () => void;
	/** The dialog closed after finding the variable gone: the page says so in its place, and takes focus. */
	onGone: () => void;
};

export function DeleteVariableDialog({
	scope,
	detail,
	usage,
	library,
	projectId,
	libraryHref,
	variableHref,
	onReread,
	onDeleted,
	onGone
}: DeleteVariableDialogProps) {
	const [open, setOpen] = useState(false);
	const [phase, setPhase] = useState<Phase>({ kind: "ready" });
	const [, startDelete] = useTransition();
	const [checking, startCheck] = useTransition();
	// This delete is on its way. Not the transition's own flag, which React keeps true until every other action on
	// the page has answered as well.
	const [deleting, setDeleting] = useState(false);
	const { code } = detail;
	const listed = new Set(library.variables.map(({ variable }) => variable.id.toLowerCase()));

	/** After a lost reply: whether the variable is still there, at the revision that was sent. Never deletes again. */
	async function confirm(etag: string) {
		const read = await onReread();
		if (read === null || read.status === "failed") return setPhase({ kind: "unknown", etag });
		if (read.status === "gone") return setPhase({ kind: "gone" });
		if (read.detail.etag === etag) return setPhase({ kind: "not-confirmed" });
		setPhase({ kind: "refused", message: DELETE_STALE, reload: null });
	}

	function remove() {
		setDeleting(true);
		startDelete(async () => {
			try {
				await send(detail.etag);
			} finally {
				setDeleting(false);
			}
		});
	}

	async function send(etag: string) {
		let result: Awaited<ReturnType<typeof deleteVariableAction>>;
		try {
			result = await deleteVariableAction({ scope, variable: detail.id, etag });
		} catch (error) {
			const cause = causeOf(error);
			if (cause !== "unknown")
				return setPhase({
					kind: "rejected",
					message: rejectionCopy(cause, "reload", "Nothing was deleted.")
				});
			return confirm(etag);
		}
		if (result.status === "done") {
			setOpen(false);
			return onDeleted();
		}
		if (result.outcome === "unconfirmed") return confirm(etag);
		if (result.httpStatus === 404) return setPhase({ kind: "gone" });
		if (result.code === "library_in_use" && result.blockers)
			return setPhase({ kind: "blocked", failure: result, links: result.blockers.variables });
		setPhase({
			kind: "refused",
			message: result.message,
			reload:
				result.httpStatus === 412
					? "close"
					: result.httpStatus === 409 || result.httpStatus === 428
						? "stay"
						: null
		});
	}

	function reread(after: (read: VariableReadResult | null) => void) {
		startCheck(async () => after(await onReread()));
	}

	/** Reads the variable again after a refusal that asked for it; a read that fails says why and can be tried again. */
	function reload(how: "stay" | "close") {
		reread(read => {
			if (read?.status === "gone") return setPhase({ kind: "gone" });
			if (read?.status !== "done")
				return setPhase({
					kind: "refused",
					message:
						read?.failure.message ?? "Couldn't reload this variable. Check the connection and try again.",
					reload: how
				});
			setPhase({ kind: "ready" });
			if (how === "close") setOpen(false);
		});
	}

	const issues = phase.kind === "blocked" ? phase.failure.issues : [];
	const blockers: readonly VariableLink[] | null =
		phase.kind === "blocked"
			? phase.links
			: phase.kind === "ready" && usage.ok && usage.data.dependent_variables.length > 0
				? usage.data.dependent_variables
				: null;
	const usageFailed = phase.kind === "ready" && !usage.ok;
	const canDelete =
		blockers === null &&
		!usageFailed &&
		phase.kind !== "gone" &&
		phase.kind !== "refused" &&
		phase.kind !== "unknown";

	const close = (
		<DialogClose asChild>
			<Button variant="outline">{canDelete ? "Keep the variable" : "Close"}</Button>
		</DialogClose>
	);

	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				// A delete on its way is answered here: closing would let edits start on a page it is about to leave.
				if (!next && deleting) return;
				setOpen(next);
				// Each opening starts from the page's latest read.
				if (!next) setPhase({ kind: "ready" });
				if (!next && phase.kind === "gone") onGone();
			}}
			// A gone variable takes its Delete button away, so the page moves focus to what replaces it.
			onCloseAutoFocus={phase.kind === "gone" ? event => event.preventDefault() : undefined}
			title={blockers ? `${code} is still in use` : `Delete ${code}?`}
			description={
				blockers || usageFailed || phase.kind === "gone"
					? undefined
					: "Forms that already use this variable keep their copy. It cannot be brought back."
			}
			trigger={
				<Button variant="danger" icon="trash-2">
					Delete
				</Button>
			}
			footer={
				<>
					{close}
					{canDelete && (
						<Button
							variant="danger-solid"
							icon="trash-2"
							busy={deleting}
							busyLabel="Deleting"
							onClick={remove}>
							Delete {code}
						</Button>
					)}
				</>
			}>
			{blockers && (
				<div className="flex min-w-0 flex-col gap-3">
					<p className="type-body text-ink">
						{phase.kind === "blocked" ? phase.failure.message : "Other variables still use this variable."}
					</p>
					<ul className="flex min-w-0 list-disc flex-col gap-1.5 pl-5">
						{blockers.map(link => {
							const sentence = blockerText(link, { library, projectId, variableId: detail.id, issues });
							return (
								<li key={link.id} className="type-body text-ink [overflow-wrap:anywhere]">
									{listed.has(link.id.toLowerCase()) ? (
										<TextLink tone="ink" href={variableHref(link.id)}>
											{sentence}
										</TextLink>
									) : (
										sentence
									)}
								</li>
							);
						})}
					</ul>
				</div>
			)}
			{usageFailed && (
				<div className="flex flex-col gap-4">
					<Note tone="attention" live="polite" title="Couldn't check which variables use it.">
						{usage.ok ? null : usage.failure.message}
					</Note>
					<div>
						<Button
							variant="ink"
							icon="refresh-cw"
							busy={checking}
							busyLabel="Checking"
							onClick={() =>
								reread(read => {
									if (read?.status === "gone") setPhase({ kind: "gone" });
								})
							}>
							Try again
						</Button>
					</div>
				</div>
			)}
			{phase.kind === "gone" && (
				<div className="flex flex-col gap-4">
					<Note tone="attention" live="polite">
						{GONE_COPY}
					</Note>
					<div>
						<ButtonLink variant="ink" icon="arrow-left" href={libraryHref}>
							Back to Library
						</ButtonLink>
					</div>
				</div>
			)}
			{phase.kind === "refused" && (
				<div className="flex flex-col gap-4">
					<Note tone="attention" live="polite">
						{phase.message}
					</Note>
					{phase.reload && (
						<div>
							<Button
								variant="ink"
								icon="refresh-cw"
								busy={checking}
								busyLabel="Reloading"
								onClick={() => phase.reload && reload(phase.reload)}>
								Reload
							</Button>
						</div>
					)}
				</div>
			)}
			{phase.kind === "not-confirmed" && (
				<Note tone="attention" live="polite">
					{NOT_CONFIRMED}
				</Note>
			)}
			{phase.kind === "unknown" && (
				<div className="flex flex-col gap-4">
					<Note tone="attention" live="polite">
						{UNCONFIRMED_CHANGE_COPY}
					</Note>
					<div>
						<Button
							variant="ink"
							icon="refresh-cw"
							busy={checking}
							busyLabel="Checking"
							onClick={() => startCheck(() => confirm(phase.etag))}>
							Check again
						</Button>
					</div>
				</div>
			)}
			{phase.kind === "rejected" && (
				<Note tone="attention" live="polite">
					{phase.message}
				</Note>
			)}
		</Dialog>
	);
}
