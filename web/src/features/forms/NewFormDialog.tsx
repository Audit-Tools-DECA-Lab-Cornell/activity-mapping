"use client";

import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useTransition } from "react";

import { Button } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Field } from "@/components/contour/Field";
import { Note } from "@/components/contour/Note";
import { type RadioRowOption, RadioRows } from "@/components/contour/RadioRows";
import { TextInput } from "@/components/contour/TextInput";
import { useToast } from "@/components/contour/Toast";
import {
	type TemplateChoices,
	templateGroups,
	templateLevelLabel,
	type TemplateSummary
} from "@/features/library/template";
import { projectHref } from "@/features/shell/navigation";
import { rejectedWith } from "@/lib/action-rejection";
import { plural } from "@/lib/labels";

import { createFormAction } from "./actions";
import { codeFromName, FORM_CODE_HINT, formCodeProblem, formNameProblem, NAME_LIMIT } from "./starter";

const BLANK = "blank";

/** The rows of "Start from" (6.3): templates by round, Universal first and then the organization's; then Blank. */
function startOptions(templates: readonly TemplateSummary[]): RadioRowOption[] {
	const rows: RadioRowOption[] = templateGroups(templates).flatMap(group =>
		group.templates.map(template => ({
			value: template.id,
			label: template.name,
			group: group.label,
			description: [
				`${group.label} · ${templateLevelLabel(template.level)} · ${plural(template.variable_count, "variable")}.`,
				template.description.trim()
			]
				.filter(Boolean)
				.join(" ")
		}))
	);
	rows.push({
		value: BLANK,
		label: "Blank",
		group: rows.length > 0 ? "Or start blank" : undefined,
		description: "One question to reword. Add your own questions and library variables in the editor."
	});
	return rows;
}

/**
 * "New form" (managers): pick what the form starts from, name it and give it a code (LIBRARY-UI.md 6.3). The
 * choices are the library's form templates the project can see, grouped by round, and Blank. From a template only
 * its identity is sent; the API copies its variables as they are at that moment into the first draft, which opens
 * in the editor. Nothing is sent until the button is pressed. "Start a form from this" opens it on a template.
 */
export function NewFormDialog({
	org,
	project,
	templates,
	initialTemplate = null,
	takenCodes
}: {
	org: string;
	project: string;
	templates: TemplateChoices;
	/** The template a "Start a form from this" link chose: the dialog opens on it. */
	initialTemplate?: string | null;
	/** The codes the project's forms already use. */
	takenCodes: readonly string[];
}) {
	const router = useRouter();
	const pathname = usePathname();
	const toast = useToast();
	const listed = templates.status === "done" ? templates.templates : [];
	const options = startOptions(listed);
	// Whether the template a link chose is listed; unknown when the list could not be read, which is said instead.
	const chosenLink =
		initialTemplate === null || templates.status === "failed"
			? null
			: listed.some(template => template.id === initialTemplate);
	const [open, setOpen] = useState(initialTemplate !== null);
	// A link's template is offered until the dialog is closed once; after that New form starts as it always does.
	const [linkUsed, setLinkUsed] = useState(false);
	// What the person picked. Until they pick, the choice follows the list as it is read now, so a list read
	// again after a failure still opens on the template a link chose.
	const [picked, setPicked] = useState<string | null>(null);
	const firstChoice =
		(initialTemplate !== null && !linkUsed && chosenLink ? initialTemplate : options[0]?.value) ?? BLANK;
	const start = picked !== null && options.some(option => option.value === picked) ? picked : firstChoice;
	const linkGone = !linkUsed && chosenLink === false;
	const [name, setName] = useState("");
	const [code, setCode] = useState("");
	const [codeTouched, setCodeTouched] = useState(false);
	const [errors, setErrors] = useState<{ name?: string; code?: string }>({});
	const [failure, setFailure] = useState<string | null>(null);
	const [pending, startCreate] = useTransition();
	const [retrying, startRetry] = useTransition();
	const nameRef = useRef<HTMLInputElement>(null);
	const codeRef = useRef<HTMLInputElement>(null);
	const chosen = listed.find(template => template.id === start) ?? null;

	function reset() {
		setName("");
		setCode("");
		setCodeTouched(false);
		setErrors({});
		setFailure(null);
		setPicked(null);
		setLinkUsed(true);
		// A "Start a form from this" address opens the dialog once; closing it leaves the plain Forms address.
		if (initialTemplate !== null) window.history.replaceState(window.history.state, "", pathname);
	}

	function changeName(value: string) {
		setName(value);
		if (!codeTouched) setCode(codeFromName(value));
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		const problems = {
			name: formNameProblem(name) ?? undefined,
			code: formCodeProblem(code, takenCodes) ?? undefined
		};
		setErrors(problems);
		setFailure(null);
		if (problems.name) return nameRef.current?.focus();
		if (problems.code) return codeRef.current?.focus();
		const from = chosen ? ({ kind: "template", id: chosen.id } as const) : ({ kind: "blank" } as const);
		startCreate(async () => {
			let result: Awaited<ReturnType<typeof createFormAction>>;
			try {
				result = await createFormAction({ org, project, start: from, code, name: name.trim() });
			} catch (error) {
				// A create may have landed: the typed name and code stay, and the reload shows whether it did.
				setFailure(rejectedWith(error, "reload", "Nothing was created."));
				return;
			}
			if (result.status === "failed") {
				setFailure(result.message);
				if (result.fields?.code) {
					setErrors({ code: result.fields.code });
					codeRef.current?.focus();
				}
				return;
			}
			setOpen(false);
			reset();
			toast({
				title: `${name.trim()} has a first draft`,
				description: chosen
					? `${result.version} opens in the editor with ${chosen.name}'s variables as the library holds them now. Nobody collects with it until you publish it.`
					: `${result.version} opens in the editor. Nobody collects with it until you publish it.`,
				tone: "saved"
			});
			router.push(projectHref(org, project, `forms/versions/${result.version}`));
		});
	}

	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				setOpen(next);
				if (!next) reset();
			}}
			title="New form"
			description="Start from a form template or a blank form. The form begins as a draft that you can change until you publish it."
			trigger={
				<Button variant="primary" icon="plus">
					New form
				</Button>
			}>
			<form onSubmit={submit} noValidate className="flex flex-col gap-6">
				{templates.status === "failed" && (
					<Note tone="attention" title="Couldn't load the form templates.">
						<span className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
							<span>{`${templates.message} A blank form can still be started.`}</span>
							<Button
								variant="outline"
								size="sm"
								icon="rotate-cw"
								busy={retrying}
								busyLabel="Loading…"
								onClick={() => startRetry(() => router.refresh())}>
								Try again
							</Button>
						</span>
					</Note>
				)}
				{templates.status === "done" && listed.length === 0 && (
					<Note>
						There are no form templates yet. Organization owners and admins make them in the organization
						library.
					</Note>
				)}
				{linkGone && (
					<Note tone="attention">
						The form template you chose is no longer available here. It may have been deleted. Choose
						another, or start blank.
					</Note>
				)}
				<RadioRows label="Start from" value={start} onValueChange={setPicked} options={options} />
				{chosen && (
					<p className="type-small text-ink-2">
						The draft copies the template&apos;s variables as the library holds them when you create the
						form. Later changes to the template or the library do not change it.
					</p>
				)}
				<Field label="Form name" htmlFor="new-form-name" error={errors.name} hint="What your team calls it.">
					<TextInput
						ref={nameRef}
						value={name}
						maxLength={NAME_LIMIT}
						autoComplete="off"
						onChange={event => changeName(event.target.value)}
					/>
				</Field>
				<Field label="Form Code" htmlFor="new-form-code" error={errors.code} hint={FORM_CODE_HINT}>
					<TextInput
						ref={codeRef}
						value={code}
						maxLength={40}
						autoComplete="off"
						spellCheck={false}
						className="font-mono"
						onChange={event => {
							setCodeTouched(true);
							setCode(event.target.value.toLowerCase());
						}}
					/>
				</Field>
				{failure && (
					<Note tone="attention" live="assertive">
						{failure}
					</Note>
				)}
				<div className="flex flex-wrap items-center justify-end gap-3">
					<DialogClose asChild>
						<Button variant="outline">Cancel</Button>
					</DialogClose>
					<Button type="submit" variant="primary" icon="plus" busy={pending} busyLabel="Creating…">
						Create form
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
