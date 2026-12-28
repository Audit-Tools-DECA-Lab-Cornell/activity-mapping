"use client";

import { type FormEvent, type KeyboardEvent, useDeferredValue, useId, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { Field } from "@/components/contour/Field";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import {
	type QuestionSuggestions,
	SuggestionList,
	suggestionOptionId,
	type SuggestionRow,
	useSuggestions
} from "@/features/library/LibrarySuggestions";

import { FORMAT_LABEL } from "./model";
import type { QuestionKind } from "./raw";

const KINDS = ["one", "many", "text", "number", "dateTime"] as const;

/**
 * Add a question: its wording and its answer format. The question joins the draft and is saved with it. It
 * starts with the selected response format; choice questions start with editable Yes and No options.
 *
 * With `suggestions`, variables in the project's library that match the wording appear under the field
 * (WEB-72). Choosing one adds it as "Add from library" does, with any parents it needs; one that cannot be
 * added says why. They appear only once the editor's library read has answered, so a slow or failed read
 * leaves the dialog as it was.
 */
export function AddQuestionDialog({
	onAdd,
	suggestions
}: {
	onAdd: (label: string, kind: QuestionKind) => void;
	suggestions?: QuestionSuggestions;
}) {
	const [open, setOpen] = useState(false);

	return (
		<Dialog
			open={open}
			onOpenChange={next => {
				setOpen(next);
				if (next) suggestions?.ensure();
			}}
			title="Add a question"
			description="Question will be added to this draft. Save the draft to keep it."
			trigger={
				<Button variant="outline" icon="plus">
					Add a question
				</Button>
			}>
			{/* Mounted on each open, so the wording, format and recent picks start fresh. */}
			{open && (
				<AddQuestionForm
					suggestions={suggestions}
					onAdd={(label, kind) => {
						onAdd(label, kind);
						setOpen(false);
					}}
					onPicked={() => setOpen(false)}
				/>
			)}
		</Dialog>
	);
}

function AddQuestionForm({
	onAdd,
	onPicked,
	suggestions
}: {
	onAdd: (label: string, kind: QuestionKind) => void;
	onPicked: () => void;
	suggestions?: QuestionSuggestions;
}) {
	const [label, setLabel] = useState("");
	const [kind, setKind] = useState<QuestionKind>("one");
	const [error, setError] = useState<string | undefined>();
	const [active, setActive] = useState<string | null>(null);
	const [refusal, setRefusal] = useState<string | null>(null);
	const labelRef = useRef<HTMLInputElement>(null);
	const listId = useId();
	// The search waits behind the typing, so a keystroke is never held up by it.
	const searched = useDeferredValue(label);
	const view = useSuggestions(suggestions, searched);
	const { rows } = view;
	const shown = rows.length > 0;
	const activeRow = rows.find(row => row.entry.variable.id === active) ?? null;

	function choose(row: SuggestionRow) {
		const { variable } = row.entry;
		if (row.state.kind !== "available") {
			setRefusal(
				row.state.kind === "in-form"
					? `${variable.code} is in this form already, as question ${row.state.number}.`
					: `${variable.code} cannot be added. ${row.state.reason}`
			);
			return;
		}
		const added = view.pick(variable);
		if (!added) {
			setRefusal(`${variable.code} can no longer be added to this form as it is now.`);
			return;
		}
		suggestions?.onPick(added);
		onPicked();
	}

	function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		// Keys that confirm or move through an input method's candidates belong to it, not to the suggestions.
		if (!shown || event.nativeEvent.isComposing || event.keyCode === 229) return;
		const index = rows.findIndex(row => row.entry.variable.id === active);
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			const next = index === -1 ? (step === 1 ? 0 : rows.length - 1) : (index + step + rows.length) % rows.length;
			setActive(rows[next]?.entry.variable.id ?? null);
			setRefusal(null);
		} else if (event.key === "Enter" && activeRow) {
			event.preventDefault();
			choose(activeRow);
		}
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		if (label.trim() === "") {
			setError("Enter the question as observers read it.");
			labelRef.current?.focus();
			return;
		}
		onAdd(label.trim(), kind);
	}

	return (
		<form onSubmit={submit} noValidate className="flex flex-col gap-6">
			<div className="flex flex-col gap-3">
				<Field label="Question Text" htmlFor="add-question-label" error={error}>
					<TextInput
						ref={labelRef}
						value={label}
						autoComplete="off"
						role={suggestions ? "combobox" : undefined}
						aria-autocomplete={suggestions ? "list" : undefined}
						aria-expanded={suggestions ? shown : undefined}
						aria-controls={shown ? listId : undefined}
						aria-activedescendant={
							activeRow ? suggestionOptionId(listId, activeRow.entry.variable.id) : undefined
						}
						onKeyDown={onKeyDown}
						onChange={event => {
							setLabel(event.target.value);
							setError(undefined);
							setActive(null);
							setRefusal(null);
						}}
					/>
				</Field>
				{shown && (
					<SuggestionList id={listId} view={view} active={active} onChoose={choose} onActive={setActive} />
				)}
				<p className="sr-only" role="status">
					{suggestions && searched === label && label.trim() !== ""
						? rows.length === 1
							? "1 library variable matches."
							: rows.length > 1
								? `${rows.length} library variables match.`
								: ""
						: ""}
				</p>
				{refusal && (
					<p className="type-small text-ink" role="alert">
						{refusal}
					</p>
				)}
			</div>
			<Field label="Answer format" htmlFor="add-question-format">
				<Select
					value={kind}
					onChange={event => {
						const selected = KINDS.find(candidate => candidate === event.target.value);
						if (selected) setKind(selected);
					}}>
					{KINDS.map(option => (
						<option key={option} value={option}>
							{FORMAT_LABEL[option]}
						</option>
					))}
				</Select>
			</Field>
			<div className="flex flex-wrap items-center justify-end gap-3">
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" variant="primary" icon="plus">
					Add question
				</Button>
			</div>
		</form>
	);
}
