"use client";

import { type ReactNode, useId } from "react";

import { Button } from "@/components/contour/Button";
import { Checkbox } from "@/components/contour/Checkbox";
import { Field } from "@/components/contour/Field";
import { Note } from "@/components/contour/Note";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";

import { ConditionEditor } from "./ConditionEditor";
import { DateTimeSettings } from "./DateTimeSettings";
import { DynamicOptionsEditor } from "./DynamicOptionsEditor";
import { FORMAT_LABEL, questionChanges } from "./model";
import { boundsProblem, NumberBoundsEditor } from "./NumberBoundsEditor";
import { optionListProblem } from "./OptionsEditor";
import { QuestionIdEditor } from "./QuestionIdEditor";
import { ADDED_SOURCE, type QuestionKind, type RawQuestion, STARTER_OPTIONS } from "./raw";
import { TextSourceSettings } from "./TextSourceSettings";

export type QuestionPatch = Partial<Omit<RawQuestion, "id">>;
export const MIN_CHOICE_OPTIONS = 2;
const KINDS = ["one", "many", "text", "number", "dateTime"] as const;

export function formatPatch(question: RawQuestion, kind: QuestionKind, timeZone = "UTC"): QuestionPatch {
	const reset = {
		numberMode: undefined,
		valueSource: undefined,
		dateTime: undefined,
		role: kind === "text" ? question.role : undefined
	};
	if (kind === "one" || kind === "many") {
		const options = question.options?.length ? question.options : [...STARTER_OPTIONS];
		return {
			...reset,
			kind,
			options,
			columns: question.columns ?? 2,
			maxLength: undefined,
			min: undefined,
			max: undefined
		};
	}
	if (kind === "text")
		return {
			...reset,
			kind,
			options: undefined,
			dynamicFrom: undefined,
			optionsPending: undefined,
			columns: undefined,
			maxLength: question.maxLength ?? 200,
			min: undefined,
			max: undefined
		};
	return {
		...reset,
		kind,
		...(kind === "dateTime" ? { dateTime: { mode: "dateTime" as const, timeZone } } : {}),
		options: undefined,
		dynamicFrom: undefined,
		optionsPending: undefined,
		columns: undefined,
		maxLength: undefined,
		min: undefined,
		max: undefined
	};
}

export function optionsProblem(question: RawQuestion): string | null {
	if (question.kind !== "one" && question.kind !== "many") return null;
	if (question.dynamicFrom) {
		const sets = Object.values(question.dynamicFrom.sets);
		if (sets.length === 0)
			return question.optionsPending && !question.required
				? null
				: "Add an option list for the controlling question's answers.";
		for (const set of sets) {
			if (set.options.length === 0 && question.optionsPending && !question.required) continue;
			const problem = optionListProblem(set.options);
			if (problem) return `${set.label}: ${problem}`;
		}
		return null;
	}
	if (!question.options?.length && question.optionsPending && !question.required) return null;
	return optionListProblem(question.options ?? [], MIN_CHOICE_OPTIONS);
}

export function isOpenQuestion(question: RawQuestion, base: RawQuestion | undefined): boolean {
	return question.source === ADDED_SOURCE && base === undefined;
}

/** Whether an editable draft offers to remove the question: added in this draft, or from the library on this page. */
export function isRemovable(question: RawQuestion, base: RawQuestion | undefined, copiedFromLibrary: boolean): boolean {
	return isOpenQuestion(question, base) || copiedFromLibrary;
}

export function saveProblem(question: RawQuestion, base?: RawQuestion): string | null {
	void base;
	if (question.label.trim() === "") return "Enter the question text first.";
	return boundsProblem(question) ?? optionsProblem(question);
}

const SHOWN = new Set(["label", "hint", "options", "required", "kind", "min", "max"]);

export function QuestionSettings({
	question,
	questions,
	base,
	baseVersion,
	readOnly,
	timeZone = "UTC",
	problems,
	copiedFromLibrary = false,
	removeRefusal = null,
	source,
	saveToLibrary,
	onChange,
	onRename,
	onRemove
}: {
	question: RawQuestion;
	questions: readonly RawQuestion[];
	base: RawQuestion | undefined;
	baseVersion: string | null;
	readOnly: boolean;
	timeZone?: string;
	problems: Readonly<Record<string, string>>;
	/** Added from the library on this page, so it can be removed until the page is left. */
	copiedFromLibrary?: boolean;
	/** Why removing the question now would change the form's round, or null when it can be removed. */
	removeRefusal?: string | null;
	/**
	 * Where a copied question came from, linked through the library read (`SourceDetails`). Without it the
	 * saved source tag is shown as words only.
	 */
	source?: ReactNode;
	/** "Save to library" for an editable draft (`SaveToLibraryDialog`), shown beside "Remove question". */
	saveToLibrary?: ReactNode;
	onChange: (patch: QuestionPatch) => void;
	onRename: (nextId: string) => string | null;
	onRemove?: () => void;
}) {
	const id = useId();
	const added = !readOnly && isOpenQuestion(question, base);
	const removable = !readOnly && isRemovable(question, base, copiedFromLibrary);
	// Nothing is saved to the library from a version that cannot change.
	const saves = !readOnly && saveToLibrary != null;
	const wording = questionChanges(question, base).filter(
		change =>
			change.field === "Question Text" ||
			change.field === "Instructions to Observers" ||
			change.field === "Required"
	);
	const earlier = questions.slice(
		0,
		Math.max(
			0,
			questions.findIndex(candidate => candidate.id === question.id)
		)
	);
	const otherProblems = Object.entries(problems).filter(([property]) => !SHOWN.has(property));
	return (
		<div className="flex min-w-0 flex-col gap-6">
			{question.librarySource && source}
			{question.librarySource && !source && (
				<div role="group" aria-label="Library source">
					<p className="type-small text-ink-2">
						From the{" "}
						{question.librarySource.level.charAt(0).toUpperCase() + question.librarySource.level.slice(1)}{" "}
						library · {question.librarySource.code}
						{question.librarySource.edited ? " · edited in this form" : ""}
					</p>
				</div>
			)}
			<Field
				label="Question Text"
				htmlFor={`${id}-label`}
				error={
					!readOnly
						? question.label.trim() === ""
							? "Enter the question as observers read it."
							: problems.label
						: undefined
				}>
				<TextInput
					value={question.label}
					readOnly={readOnly}
					onChange={event => onChange({ label: event.target.value })}
				/>
			</Field>
			<QuestionIdEditor key={question.id} value={question.id} readOnly={readOnly} onRename={onRename} />
			{readOnly && (
				<p className="type-small text-ink-2">
					Saved dataset column names:{" "}
					{[
						...new Set(
							[
								question.exportColumn,
								...Object.values(question.dynamicFrom?.sets ?? {}).map(set => set.exportColumn)
							].filter(Boolean)
						)
					].join(", ") || "None assigned in this version"}
					. New drafts use the Question ID.
				</p>
			)}
			<Field
				label="Instructions to Observers"
				htmlFor={`${id}-guidance`}
				optional
				error={!readOnly ? problems.hint : undefined}>
				<TextInput
					value={question.hint ?? ""}
					readOnly={readOnly}
					onChange={event => onChange({ hint: event.target.value || undefined })}
				/>
			</Field>
			{baseVersion && wording.length > 0 && base && (
				<Note tone="waiting" icon="pencil" live="polite">
					<p className="font-semibold text-waiting">Changed from {baseVersion}</p>
					{wording.map(change => (
						<p key={change.field} className="mt-1">
							{wording.length > 1 ? `${change.field} was: ` : "Was: "}“{change.was}”
						</p>
					))}
				</Note>
			)}
			{!base && baseVersion && (
				<Note tone="waiting" icon="pencil">
					<p className="font-semibold text-waiting">New in this version</p>
					<p className="mt-1">
						{baseVersion} does not have this question, so no earlier observation answers it.
					</p>
				</Note>
			)}
			<Field label="Answer format" htmlFor={`${id}-format`}>
				{added ? (
					<Select
						value={question.kind}
						onChange={event => {
							const kind = KINDS.find(candidate => candidate === event.target.value);
							if (kind) onChange(formatPatch(question, kind, timeZone));
						}}>
						{KINDS.map(kind => (
							<option key={kind} value={kind}>
								{FORMAT_LABEL[kind]}
							</option>
						))}
					</Select>
				) : (
					<TextInput value={FORMAT_LABEL[question.kind]} readOnly />
				)}
			</Field>
			{(question.kind === "one" || question.kind === "many") && (
				<DynamicOptionsEditor
					question={question}
					earlier={earlier}
					readOnly={readOnly}
					problem={problems.options}
					onChange={onChange}
				/>
			)}
			{question.kind === "number" && (
				<>
					<Field label="Number type" htmlFor={`${id}-number-mode`}>
						<Select
							value={question.numberMode ?? "integer"}
							disabled={readOnly}
							onChange={event =>
								onChange({ numberMode: event.target.value === "decimal" ? "decimal" : undefined })
							}>
							<option value="integer">Whole number</option>
							<option value="decimal">Decimal number</option>
						</Select>
					</Field>
					<NumberBoundsEditor
						key={`${question.id}-${question.numberMode}`}
						question={question}
						readOnly={readOnly}
						onChange={onChange}
					/>
				</>
			)}
			{question.kind === "dateTime" && (
				<DateTimeSettings question={question} readOnly={readOnly} onChange={onChange} />
			)}
			{question.kind === "text" && (
				<TextSourceSettings question={question} readOnly={readOnly} onChange={onChange} />
			)}
			{question.kind === "text" && question.maxLength !== undefined && (
				<p className="type-small text-ink-2">
					Written answers can contain up to {question.maxLength} characters.
				</p>
			)}
			<Checkbox
				id={`${id}-required`}
				checked={question.required ?? false}
				disabled={readOnly}
				onCheckedChange={required => onChange({ required })}>
				Response required when question is visible
			</Checkbox>
			<ConditionEditor question={question} earlier={earlier} readOnly={readOnly} onChange={onChange} />
			{otherProblems.length > 0 && (
				<Note tone="attention" title="The last save refused this question.">
					{otherProblems.map(([property, problem]) => (
						<span key={property} className="block">
							{property}: {problem}
						</span>
					))}
				</Note>
			)}
			{(saves || (removable && onRemove)) && (
				<div className="flex flex-col gap-6 border-t border-rule pt-6">
					{saves && <div>{saveToLibrary}</div>}
					{removable &&
						onRemove &&
						(removeRefusal ? (
							<p className="type-small text-ink">
								<span className="font-semibold">Cannot be removed now. </span>
								{removeRefusal}
							</p>
						) : (
							<div>
								<Button variant="danger" icon="trash-2" onClick={onRemove}>
									Remove question
								</Button>
								<p className="mt-2 type-small text-ink-2">
									{added
										? "Only a question added in this draft can be removed. It leaves the draft when you save."
										: "You added this question from the library on this page, so it can be removed until you leave the page. It leaves the draft when you save."}
								</p>
							</div>
						))}
				</div>
			)}
		</div>
	);
}
