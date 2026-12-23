"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";

import { Button, ButtonLink } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Field } from "@/components/contour/Field";
import { Island } from "@/components/contour/Island";
import { Note } from "@/components/contour/Note";
import { PageHeader } from "@/components/contour/PageHeader";
import { RadioRows } from "@/components/contour/RadioRows";
import { ScreenState } from "@/components/contour/ScreenState";
import { Textarea } from "@/components/contour/Textarea";
import { TextInput } from "@/components/contour/TextInput";
import { TextLink } from "@/components/contour/TextLink";
import { useToast } from "@/components/contour/Toast";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { PRODUCT_NAME } from "@/lib/brand";
import { plural } from "@/lib/labels";
import { useHere } from "@/lib/useHere";
import { useMediaQuery } from "@/lib/useMediaQuery";

import { ActionNote } from "../forms/ActionNote";
import { isZoneForm } from "../forms/model";
import type { FormActionFailure } from "../forms/result";
import { useLeaveGuard } from "../shell/useLeaveGuard";
import { readScopeLibraryAction } from "./actions";
import { DeleteTemplateDialog } from "./DeleteTemplateDialog";
import { type Added, LibraryPanel, usePickerState } from "./LibraryPanel";
import type { Library, LibraryVariable } from "./schema";
import type { LibraryLoad } from "./source";
import {
	appendPicked,
	moveInTemplate,
	removeFromTemplate,
	type Round,
	ROUND_LABEL,
	TEMPLATE_DESCRIPTION_MAX,
	TEMPLATE_NAME_MAX,
	type TemplateBody,
	templateCopies,
	type TemplateDetail,
	templateFieldProblems,
	templateIssueSentences,
	templatePageHref,
	templateProblems,
	templatesHref
} from "./template";
import {
	checkTemplateAction,
	createTemplateAction,
	listTemplatesAction,
	replaceTemplateAction,
	type TemplateSaveResult
} from "./template-actions";
import { TemplatePreview } from "./TemplatePreview";
import { TemplateVariables } from "./TemplateVariables";
import { libraryHref, type LibraryPlace, newVariableHref } from "./variable";

/** What the editor holds: the whole template as a save would send it, its name and description as typed. */
type Content = {
	readonly name: string;
	readonly description: string;
	readonly round: Round;
	readonly ids: readonly string[];
};

/** The version the editor's content stands on: the one it opened with, then each one it saved. */
type Base = { readonly id: string; readonly etag: string; readonly revision: number };

type Result =
	| {
			readonly kind: "failed";
			readonly failure: FormActionFailure;
			readonly inspect?: { href: string; label: string };
	  }
	| { readonly kind: "invalid"; readonly sentences: readonly string[] };

function sameContent(a: Content, b: Content): boolean {
	return (
		a.name === b.name &&
		a.description === b.description &&
		a.round === b.round &&
		a.ids.length === b.ids.length &&
		a.ids.every((id, index) => b.ids[index] === id)
	);
}

function contentOf(template: TemplateDetail | null): Content {
	return {
		name: template?.name ?? "",
		description: template?.description ?? "",
		round: template?.round ?? "standard",
		ids: template?.variable_ids ?? []
	};
}

/** What the API stores for a save of this content: the name and description without outer spaces. */
function bodyOf(content: Content): TemplateBody {
	return {
		name: content.name.trim(),
		description: content.description.trim(),
		round: content.round,
		variable_ids: content.ids
	};
}

/** Whether a stored template holds exactly what a save of this content sent. */
function holds(template: TemplateDetail, body: TemplateBody): boolean {
	return (
		template.name === body.name &&
		template.description === body.description &&
		template.round === body.round &&
		template.variable_ids.length === body.variable_ids.length &&
		template.variable_ids.every((id, index) => body.variable_ids[index] === id)
	);
}

const TYPED_SINCE = "What you changed while it saved is still here. Save changes to keep it.";

/**
 * The organization's template editor (LIBRARY-UI.md 6.2, WEB-69): name, description and round; the ordered list on
 * the left; the Library panel limited to Universal and Organization on the right, or the preview. Adding brings
 * each parent first; moving a variable above one its rule needs, or removing one another needs, is refused with
 * the reason; a template keeps exactly the order shown. No "Add a question": a new question is made a variable
 * first. Save sends the whole template, a stale save keeps the edits and offers Reload, and a save whose answer
 * was lost is checked by reading, never by saving again. Unsaved edits are guarded on the way out.
 */
export function TemplateEditor({
	org,
	placeName,
	library: pageLibrary,
	template,
	onReload
}: {
	org: string;
	/** The organization, for the preview's header. */
	placeName: string;
	/** The organization's library, read with the page: Universal and Organization variables. */
	library: Library;
	/** The template being edited, with its ETag; null for a new one. */
	template: TemplateDetail | null;
	/**
	 * Reads the page again and starts the editor from the latest: after a stale save. `held` is the version the
	 * editor's content stands on, so a page that already holds a newer one starts the editor from it at once.
	 */
	onReload: (held: { readonly revision: number } | null) => void;
}) {
	const router = useRouter();
	const toast = useToast();
	const place: LibraryPlace = { scope: "organization", org };
	const titleId = useId();
	const previewId = useId();
	const panelId = useId();
	const nameRef = useRef<HTMLInputElement>(null);
	const descriptionRef = useRef<HTMLTextAreaElement>(null);
	const opener = useRef<HTMLButtonElement>(null);

	const [load, setLoad] = useState<LibraryLoad>({ status: "done", library: pageLibrary });
	const library = load.status === "done" ? load.library : pageLibrary;
	const byId = useMemo(
		() => new Map<string, LibraryVariable>(library.variables.map(entry => [entry.variable.id, entry.variable])),
		[library.variables]
	);

	const [saved, setSaved] = useState<Content>(() => contentOf(template));
	const [content, setContent] = useState<Content>(() => contentOf(template));
	// The content as it is now, for a save that answers after more typing.
	const latest = useRef(content);
	useEffect(() => {
		latest.current = content;
	}, [content]);
	const [base, setBase] = useState<Base | null>(() =>
		template ? { id: template.id, etag: template.etag, revision: template.revision } : null
	);
	const [errors, setErrors] = useState<{ name?: string; description?: string; variables?: string }>({});
	const [result, setResult] = useState<Result | null>(null);
	// Its own state and no transition: React holds every navigation until a transition's request is answered, so a
	// save that is never answered would keep the person on this page.
	const [saving, setSaving] = useState(false);
	const [preview, setPreview] = useState<"hidden" | "loading" | "shown">("hidden");
	const [previewNote, setPreviewNote] = useState<string | undefined>(undefined);

	const picker = usePickerState();
	const [panelOpen, setPanelOpen] = useState(false);
	const wide = useMediaQuery("(min-width: 64rem)");

	const dirty = !sameContent(content, saved);
	const guard = useLeaveGuard(dirty);
	const here = useHere();
	// The leave guard as it stands now, for a save that answers after the person asked to leave.
	const latestGuard = useRef(guard);
	useEffect(() => {
		latestGuard.current = guard;
	});
	const copies = useMemo(() => templateCopies(content.ids, byId, content.name), [content.ids, byId, content.name]);
	const problems = useMemo(() => templateProblems(content.ids, byId), [content.ids, byId]);
	const problemsAt = useMemo(() => {
		const map = new Map<number, string[]>();
		for (const problem of problems) map.set(problem.index, [...(map.get(problem.index) ?? []), problem.sentence]);
		return map;
	}, [problems]);
	const zone = copies.raw.questions.length > 0 && isZoneForm(copies.raw);
	const roundNote =
		copies.raw.questions.length === 0
			? null
			: zone && content.round === "standard"
				? "These variables ask only about a zone, so map packages would use a form started from this template for the Inventory round."
				: !zone && content.round === "inventory"
					? "These variables include questions about play, so map packages would use a form started from this template for observing play, not for the Inventory round."
					: null;

	function change(patch: Partial<Content>) {
		setContent(current => ({ ...current, ...patch }));
		setResult(null);
	}

	/** Reads the organization's library again; the panel and the preview then follow what it says now (C5). */
	async function readLibrary(): Promise<boolean> {
		setLoad(current =>
			current.status === "done"
				? { status: "done", library: current.library, refreshing: true }
				: { status: "loading" }
		);
		let answer: Awaited<ReturnType<typeof readScopeLibraryAction>>;
		try {
			answer = await readScopeLibraryAction({ org });
		} catch (error) {
			const cause = causeOf(error);
			answer = {
				status: "failed",
				failure: {
					code: "unknown",
					kind: cause === "updated" ? "rejected" : "retry",
					message: rejectionCopy(cause, "read", "")
				}
			};
		}
		if (answer.status === "done") {
			setLoad({ status: "done", library: answer.library });
			return true;
		}
		const failure = answer.failure;
		setLoad(current =>
			current.status === "done"
				? { status: "done", library: current.library, refreshFailure: failure }
				: { status: "failed", failure }
		);
		return false;
	}

	function showPreview() {
		setPreview("loading");
		void readLibrary().then(read => {
			setPreview("shown");
			setPreviewNote(
				read
					? "Shows the variables as the library held them when it was last read. Answers here are never saved."
					: "The library could not be read again, so this shows the variables as they were when the page opened. Read it again to try once more."
			);
		});
	}

	function openLibrary() {
		picker.reset();
		setPanelOpen(true);
	}

	function closeLibrary() {
		setPanelOpen(false);
		if (wide) requestAnimationFrame(() => opener.current?.focus());
	}

	function addFromLibrary(added: Added) {
		const next = appendPicked(content.ids, added.questions);
		const count = next.length - content.ids.length;
		change({ ids: next });
		setErrors(current => ({ ...current, variables: undefined }));
		closeLibrary();
		toast({
			title: count === 1 ? "1 variable added to the template" : `${count} variables added to the template`,
			description: "They are at the end of the list. Save the template to keep them.",
			tone: "saved"
		});
	}

	function move(id: string, target: number): string | null {
		const edit = moveInTemplate(content.ids, id, target, byId);
		if (!edit.ok) return edit.problem;
		change({ ids: edit.ids });
		return null;
	}

	function remove(id: string): string | null {
		const edit = removeFromTemplate(content.ids, id, byId);
		if (!edit.ok) return edit.problem;
		change({ ids: edit.ids });
		return null;
	}

	function discard() {
		setContent(saved);
		setErrors({});
		setResult(null);
	}

	/** After a save that landed: the editor stands on the saved version; a new template opens its own page. */
	function landed(sent: Content, stored: TemplateDetail, created: boolean) {
		setBase({ id: stored.id, etag: stored.etag, revision: stored.revision });
		setSaved(sent);
		const typedSince = !sameContent(latest.current, sent);
		toast({
			title: `${stored.name} is saved`,
			description:
				typedSince && here.current
					? TYPED_SINCE
					: "Forms started from it from now on copy these variables. Forms already started keep their questions.",
			tone: "saved"
		});
		// An answer that arrives after the person left never takes them back.
		if (!here.current) return;
		// Someone already asked to go elsewhere, and nothing is unsaved now: go there.
		if (!typedSince && latestGuard.current.leavingTo !== null) return latestGuard.current.leave();
		if (created && !typedSince) return latestGuard.current.go(templatePageHref(place, stored.id));
		router.refresh();
	}

	async function afterLostSave(sent: Content): Promise<Result | null> {
		const body = bodyOf(sent);
		if (base) {
			try {
				const check = await checkTemplateAction({ org, template: base.id });
				if (check.status === "present") {
					if (check.template.revision > base.revision && holds(check.template, body)) {
						landed(sent, check.template, false);
						return null;
					}
					if (check.template.revision === base.revision)
						return {
							kind: "failed",
							failure: {
								status: "failed",
								message: `${PRODUCT_NAME} did not confirm the save. The template is unchanged in the library, so nothing was saved. Save again.`
							}
						};
					return {
						kind: "failed",
						failure: {
							status: "failed",
							message: `${PRODUCT_NAME} did not confirm the save, and someone else has changed the template since. Your changes are still here. Reload to see the latest.`,
							conflict: true
						}
					};
				}
				if (check.status === "gone")
					return {
						kind: "failed",
						failure: {
							status: "failed",
							message: `${PRODUCT_NAME} did not confirm the save, and the template is no longer in the library.`
						}
					};
			} catch {
				// The check was lost too.
			}
			return {
				kind: "failed",
				failure: {
					status: "failed",
					message: `${PRODUCT_NAME} could not confirm the save. Your changes are still here. Reload the page to check before you save again.`
				}
			};
		}
		// A create is never sent again on its own: the manager sees what the library holds now and decides.
		try {
			const list = await listTemplatesAction({ org });
			if (list.status === "done") {
				const found = list.templates.find(
					candidate =>
						candidate.level === "organization" &&
						candidate.name === body.name &&
						candidate.round === body.round &&
						candidate.variable_count === body.variable_ids.length
				);
				if (found)
					return {
						kind: "failed",
						failure: {
							status: "failed",
							message: `${PRODUCT_NAME} did not confirm the save. The library now has a template named ${found.name}. Open it to check it is the one you saved before you save again.`
						},
						inspect: { href: templatePageHref(place, found.id), label: `Open ${found.name}` }
					};
				return {
					kind: "failed",
					failure: {
						status: "failed",
						message: `${PRODUCT_NAME} did not confirm the save, and the library has no template named ${body.name}. Save again.`
					}
				};
			}
		} catch {
			// The read was lost too.
		}
		return {
			kind: "failed",
			failure: {
				status: "failed",
				message: `${PRODUCT_NAME} could not confirm the save. Your changes are still here. Reload the page to check before you save again.`
			}
		};
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		const sent = content;
		const found = templateFieldProblems({ name: sent.name, description: sent.description, count: sent.ids.length });
		setErrors(found);
		setResult(null);
		if (found.name) return nameRef.current?.focus();
		if (found.description) return descriptionRef.current?.focus();
		if (found.variables) return opener.current?.focus();
		if (problems.length > 0)
			return setResult({ kind: "invalid", sentences: problems.map(problem => problem.sentence) });
		const body = bodyOf(sent);
		setSaving(true);
		void send(sent, body).finally(() => setSaving(false));
	}

	/** Sends the whole template and shows what the library answered. */
	async function send(sent: Content, body: TemplateBody) {
		let answer: TemplateSaveResult;
		try {
			answer = base
				? await replaceTemplateAction({
						org,
						template: base.id,
						etag: base.etag,
						...body,
						variable_ids: [...body.variable_ids]
					})
				: await createTemplateAction({ org, ...body, variable_ids: [...body.variable_ids] });
		} catch (error) {
			const cause = causeOf(error);
			if (cause !== "unknown")
				return setResult({
					kind: "failed",
					failure: { status: "failed", message: rejectionCopy(cause, "kept", "Nothing was saved.") }
				});
			answer = { status: "unconfirmed" };
		}
		switch (answer.status) {
			case "saved":
				return landed(sent, answer.template, base === null);
			case "stale":
				return setResult({
					kind: "failed",
					failure: { status: "failed", message: answer.message, conflict: true }
				});
			case "gone":
				return setResult({ kind: "failed", failure: { status: "failed", message: answer.message } });
			case "invalid":
				return setResult({
					kind: "invalid",
					sentences: templateIssueSentences(answer.issues, sent.ids, byId)
				});
			case "failed":
				return setResult({ kind: "failed", failure: { status: "failed", message: answer.message } });
			case "unconfirmed": {
				const outcome = await afterLostSave(sent);
				if (outcome) setResult(outcome);
				return;
			}
		}
	}

	const isNew = base === null;
	const title = isNew ? "New form template" : saved.name;
	// Reload starts again from the latest stored version. On New template, after a create that answered while more
	// was typed, that version is the created template's own page; reading this page again would keep its old ETag.
	const reload =
		template === null && base !== null ? () => guard.go(templatePageHref(place, base.id)) : () => onReload(base);
	const libraryBeside = panelOpen && wide;

	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				breadcrumbs={[
					{ label: "Library", href: libraryHref(place) },
					{ label: "Form templates", href: templatesHref(place) },
					{ label: title }
				]}
				title={title}
				lead="A form template lists library variables in the order a new form asks them. Forms started from it copy the variables as they are at that moment."
			/>
			<form onSubmit={submit} noValidate aria-labelledby={titleId} className="flex flex-col gap-6">
				<h2 id={titleId} className="sr-only">
					{isNew ? "New form template" : `Edit ${saved.name}`}
				</h2>
				<div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
					<div className="flex min-w-0 flex-col gap-6">
						<Island title="Template" divided={false}>
							<div className="flex flex-col gap-5">
								<Field label="Name" htmlFor="template-name" error={errors.name}>
									<TextInput
										ref={nameRef}
										value={content.name}
										maxLength={TEMPLATE_NAME_MAX}
										autoComplete="off"
										onChange={event => {
											change({ name: event.target.value });
											setErrors(current => ({ ...current, name: undefined }));
										}}
									/>
								</Field>
								<Field
									label="Description"
									htmlFor="template-description"
									optional
									error={errors.description}
									hint="What a form started from it asks, shown in the New form dialog.">
									<Textarea
										ref={descriptionRef}
										value={content.description}
										maxLength={TEMPLATE_DESCRIPTION_MAX}
										showCount
										rows={3}
										onChange={event => {
											change({ description: event.target.value });
											setErrors(current => ({ ...current, description: undefined }));
										}}
									/>
								</Field>
								<RadioRows
									label="Round"
									value={content.round}
									onValueChange={value =>
										change({ round: value === "inventory" ? "inventory" : "standard" })
									}
									options={[
										{
											value: "standard",
											label: ROUND_LABEL.standard,
											description:
												"Listed with the forms observers answer at each observation of play."
										},
										{
											value: "inventory",
											label: ROUND_LABEL.inventory,
											description:
												"Listed with the forms observers answer once per zone in an Inventory round."
										}
									]}
								/>
								{roundNote && <Note tone="attention">{roundNote}</Note>}
							</div>
						</Island>
						<Island
							title="Variables"
							meta={plural(content.ids.length, "variable")}
							flush
							divided={false}
							actions={
								<Button
									ref={opener}
									variant="outline"
									icon="book-open"
									aria-expanded={panelOpen}
									aria-controls={panelOpen ? panelId : undefined}
									onClick={openLibrary}>
									Add from library
								</Button>
							}>
							<p className="px-island-pad pb-4 type-small text-ink-2">
								Templates hold library variables only. To include a new question, create it in the
								organization library first.{" "}
								<TextLink tone="ink" href={newVariableHref(place, "organization")}>
									New variable
								</TextLink>
							</p>
							{errors.variables && (
								<p className="px-island-pad pb-4 type-small font-semibold text-attention" role="alert">
									{errors.variables}
								</p>
							)}
							{content.ids.length === 0 ? (
								<div className="border-t border-rule">
									<ScreenState
										kind="empty"
										icon="list"
										headingLevel={3}
										title="No variables yet"
										body="Use Add from library to choose Universal and Organization variables. A variable whose rule needs another brings it too."
									/>
								</div>
							) : (
								<div className="border-t border-rule">
									<TemplateVariables
										place={place}
										ids={content.ids}
										byId={byId}
										sites={library.sites}
										editing={{ onMove: move, onRemove: remove, problems: problemsAt }}
									/>
								</div>
							)}
						</Island>
					</div>
					{libraryBeside ? (
						<LibraryPanel
							id={panelId}
							mode="inline"
							open
							target="template"
							picker={picker}
							load={load}
							raw={copies.raw}
							removable={() => true}
							onRetry={() => void readLibrary()}
							onAdd={addFromLibrary}
							onClose={closeLibrary}
							returnFocus={opener}
						/>
					) : (
						<div className="flex min-w-0 flex-col gap-4 xl:col-span-2">
							{preview === "shown" ? (
								<TemplatePreview
									raw={copies.raw}
									title={content.name.trim()}
									placeName={placeName}
									headingId={previewId}
									note={previewNote}
								/>
							) : (
								<Island title="As observers see it" divided={false}>
									<p className="type-body text-ink">
										See the template as observers would see a form started from it now. The library
										is read again first, so each variable shows as it is now, not as it was when
										this page opened.
									</p>
								</Island>
							)}
							<div>
								<Button
									variant="outline"
									icon={preview === "shown" ? "rotate-cw" : "eye"}
									busy={preview === "loading"}
									busyLabel="Reading the library…"
									onClick={showPreview}>
									{preview === "shown" ? "Read the library again" : "Show as observers see it"}
								</Button>
							</div>
						</div>
					)}
				</div>

				{result?.kind === "invalid" && (
					<Note tone="attention" live="assertive" title="Nothing was saved.">
						<ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
							{result.sentences.map(sentence => (
								<li key={sentence}>{sentence}</li>
							))}
						</ul>
					</Note>
				)}
				{result?.kind === "failed" && (
					<div className="flex flex-col gap-2">
						<ActionNote failure={result.failure} onReload={reload} />
						{result.inspect && (
							<TextLink href={result.inspect.href} arrow="right">
								{result.inspect.label}
							</TextLink>
						)}
					</div>
				)}
				<div className="flex flex-wrap items-center justify-between gap-4 border-t border-rule pt-5">
					<div className="flex flex-wrap items-center gap-3">
						<Button type="submit" variant="primary" icon="check" busy={saving} busyLabel="Saving…">
							{isNew ? "Save template" : "Save changes"}
						</Button>
						{isNew ? (
							<ButtonLink variant="outline" href={templatesHref(place)}>
								Cancel
							</ButtonLink>
						) : (
							dirty && (
								<Button variant="outline" icon="undo-2" onClick={discard}>
									Discard changes
								</Button>
							)
						)}
					</div>
					<p role="status" className="type-small text-ink-2">
						{dirty ? "Unsaved changes" : isNew ? "Nothing saved yet" : "All changes saved"}
					</p>
				</div>
			</form>

			{base && !isNew && (
				<Island title="Delete this template" divided={false}>
					<div className="flex flex-col items-start gap-4">
						<p className="type-body text-ink">
							Forms already started from it keep their questions, and its variables stay in the library.
						</p>
						<DeleteTemplateDialog
							org={org}
							template={{ id: base.id, name: saved.name, etag: base.etag }}
							templatesHref={templatesHref(place)}
							onReload={reload}
							onDeleted={message => {
								toast({
									title: message,
									description: "Forms already started from it keep their questions.",
									tone: "saved"
								});
								guard.go(templatesHref(place));
							}}
						/>
					</div>
				</Island>
			)}

			{!wide && (
				<LibraryPanel
					id={panelId}
					mode="sheet"
					open={panelOpen}
					target="template"
					picker={picker}
					load={load}
					raw={copies.raw}
					removable={() => true}
					onRetry={() => void readLibrary()}
					onAdd={addFromLibrary}
					onClose={closeLibrary}
					returnFocus={opener}
				/>
			)}

			<Dialog
				open={guard.leavingTo !== null}
				onOpenChange={open => {
					if (!open) guard.stay();
				}}
				title={saving ? "Leave this page?" : "Leave without saving?"}
				description={
					saving
						? `Your save is still on its way, and may go through after you leave. ${isNew ? "What you typed since is lost. Check the form templates before you make this one again." : "What you changed since is lost."}`
						: isNew
							? "This template is not saved. If you leave, it is lost."
							: "This template has changes that are not saved. If you leave, they are lost and the library keeps the template as it was."
				}
				footer={
					<>
						<DialogClose asChild>
							<Button variant="outline">Keep editing</Button>
						</DialogClose>
						<Button variant="danger-solid" icon="arrow-right" onClick={guard.leave}>
							{saving ? "Leave this page" : "Leave without saving"}
						</Button>
					</>
				}
			/>
		</div>
	);
}
