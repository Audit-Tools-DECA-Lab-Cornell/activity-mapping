"use client";

import { useState } from "react";

import { Button } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { TextLink } from "@/components/contour/TextLink";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { UNCONFIRMED_CHANGE_COPY } from "@/lib/api/errors";
import { PRODUCT_NAME } from "@/lib/brand";
import { useHere } from "@/lib/useHere";

import { ActionNote } from "../forms/ActionNote";
import type { FormActionFailure } from "../forms/result";
import { checkTemplateAction, deleteTemplateAction, type TemplateDeleteResult } from "./template-actions";

type Shown =
	| { readonly kind: "ask" }
	| { readonly kind: "failed"; readonly failure: FormActionFailure }
	| { readonly kind: "gone"; readonly message: string };

const NOTHING = "Nothing was deleted.";

/** What every template delete keeps (L16): forms already started from it, and the variables it lists. */
export const TEMPLATE_DELETE_KEEPS =
	"Forms already started from it keep their questions, and its variables stay in the library.";

/**
 * Delete an Organization template (6.2), for its organization's owners and admins. It goes only if it is still as
 * the page read it; a stale page is refused with a reload. A delete whose answer was lost is checked by reading
 * the template again, never by deleting again. `onDeleted` leaves the page, which the editor guards.
 */
export function DeleteTemplateDialog({
	org,
	template,
	templatesHref,
	onDeleted,
	onReload
}: {
	org: string;
	template: { readonly id: string; readonly name: string; readonly etag: string };
	templatesHref: string;
	onDeleted: (message: string) => void;
	/** Reads the page again after a refusal that needs the latest. */
	onReload: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [shown, setShown] = useState<Shown>({ kind: "ask" });
	// Its own state and no transition: React holds every navigation until a transition's request is answered.
	const [pending, setPending] = useState(false);
	const here = useHere();

	function show(result: TemplateDeleteResult) {
		switch (result.status) {
			case "deleted":
				setOpen(false);
				onDeleted(`${template.name} is deleted`);
				return;
			case "stale":
				return setShown({
					kind: "failed",
					failure: { status: "failed", message: result.message, conflict: true }
				});
			case "gone":
				return setShown({ kind: "gone", message: result.message });
			case "failed":
				return setShown({ kind: "failed", failure: { status: "failed", message: result.message } });
			case "unconfirmed":
				return;
		}
	}

	async function remove() {
		setPending(true);
		try {
			let result: TemplateDeleteResult;
			try {
				result = await deleteTemplateAction({ org, template: template.id, etag: template.etag });
			} catch (error) {
				const cause = causeOf(error);
				if (cause !== "unknown") {
					if (here.current)
						setShown({
							kind: "failed",
							failure: { status: "failed", message: rejectionCopy(cause, "reload", NOTHING) }
						});
					return;
				}
				result = { status: "unconfirmed" };
			}
			// An answer that arrives after the person left never takes them anywhere.
			if (result.status === "unconfirmed") {
				const known = await afterLostCall();
				if (here.current) setShown(known);
				return;
			}
			if (here.current) show(result);
		} finally {
			setPending(false);
		}
	}

	/** The delete's own answer never came back: only the library can say whether it landed. */
	async function afterLostCall(): Promise<Shown> {
		try {
			const check = await checkTemplateAction({ org, template: template.id });
			if (check.status === "gone")
				return {
					kind: "gone",
					message: `${PRODUCT_NAME} did not confirm the delete, and the template is no longer in the library.`
				};
			if (check.status === "present")
				return {
					kind: "failed",
					failure: {
						status: "failed",
						message: `${PRODUCT_NAME} did not confirm the delete. The template is still in the library, so nothing was deleted. Try again.`,
						conflict: check.template.etag !== template.etag
					}
				};
		} catch {
			// The check was lost too: nothing more is known.
		}
		return { kind: "failed", failure: { status: "failed", message: UNCONFIRMED_CHANGE_COPY } };
	}

	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				if (pending) return;
				setOpen(next);
				if (!next) setShown({ kind: "ask" });
			}}
			title={`Delete ${template.name}?`}
			description={
				shown.kind === "gone" ? undefined : "The template leaves the library for good. This cannot be undone."
			}
			trigger={
				<Button variant="danger" icon="trash-2">
					Delete template
				</Button>
			}
			footer={
				shown.kind === "gone" || (shown.kind === "failed" && shown.failure.conflict) ? (
					<DialogClose asChild>
						<Button variant="outline">Close</Button>
					</DialogClose>
				) : (
					<>
						<DialogClose asChild>
							<Button variant="outline" disabled={pending}>
								Keep it
							</Button>
						</DialogClose>
						<Button
							variant="danger-solid"
							icon="trash-2"
							busy={pending}
							busyLabel="Deleting…"
							onClick={() => void remove()}>
							Delete template
						</Button>
					</>
				)
			}>
			{shown.kind === "gone" ? (
				<div className="flex flex-col gap-3">
					<p className="type-body text-ink">{shown.message}</p>
					<TextLink href={templatesHref} arrow="right">
						Back to the form templates
					</TextLink>
				</div>
			) : (
				<div className="flex flex-col gap-4">
					<p className="type-body text-ink">{TEMPLATE_DELETE_KEEPS}</p>
					<ActionNote
						failure={shown.kind === "failed" ? shown.failure : null}
						onReload={() => {
							setOpen(false);
							setShown({ kind: "ask" });
							onReload();
						}}
					/>
				</div>
			)}
		</Dialog>
	);
}
