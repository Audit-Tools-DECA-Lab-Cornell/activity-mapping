"use client";

import { useId } from "react";

import { Checkbox } from "@/components/contour/Checkbox";
import { Field } from "@/components/contour/Field";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import type { Condition } from "@/lib/forms";

import { ConditionEditor } from "../forms/ConditionEditor";
import { DateTimeSettings } from "../forms/DateTimeSettings";
import { DynamicOptionsEditor } from "../forms/DynamicOptionsEditor";
import { FORMAT_LABEL } from "../forms/model";
import { boundsProblem, NumberBoundsEditor } from "../forms/NumberBoundsEditor";
import { formatPatch, optionsProblem, type QuestionPatch } from "../forms/QuestionSettings";
import { type Act, ADDED_SOURCE, type RawDefinition, type RawQuestion, STARTER_OPTIONS } from "../forms/raw";
import { TextSourceSettings } from "../forms/TextSourceSettings";
import { type Destination, eligibleParents, pseudoQuestions } from "./levels";
import { levelLabel } from "./model";
import { conditionParents, libraryCopy, parentsOf } from "./pick";
import { type Library, type LibraryVariable, type Section, SECTIONS } from "./schema";
import { codeProblem, groupProblem, type LibrarySettingsInput, toLibrarySettings, variableQuestion } from "./settings";

/**
 * The variable page's Settings column (LIBRARY-UI.md 4.3): the form editor's own pieces, plus the variable's
 * Group and Form section, and its Code when it is new. The question is edited in "key space": a display rule
 * or answer list names another variable by a readable key (its code, with its level when two share it), because
 * the form editor's pieces print the name they hold beside the label, and a variable's UUID is never shown. The
 * keys go back to UUIDs only when the settings are sent (`settingsOf`).
 */

export type VariableDraft = {
	/** The variable as a form question; its references are keys (`References`), its id is its data column. */
	readonly question: RawQuestion;
	readonly group: string;
	readonly section: Section;
};

/** How the page names other variables while editing, and which of them this variable's level may use. */
export type References = {
	/** The variables this level may name, as the form editor's pieces list earlier questions. */
	readonly earlier: readonly RawQuestion[];
	keyOf(id: string): string;
	/** The UUID a key stands for; a key the page did not make is returned as it is. */
	idOf(key: string): string;
	/** Whether a key names a variable this level may use. */
	allowed(key: string): boolean;
};

/** A variable the library read no longer lists. Its UUID is kept, so the API names the problem itself. */
const UNKNOWN = "Not in the library";

function conditionWith(condition: Condition, rename: (ref: string) => string): Condition {
	if (condition.kind === "all" || condition.kind === "any")
		return { ...condition, of: condition.of.map(part => conditionWith(part, rename)) };
	return { ...condition, question: rename(condition.question) };
}

/** Every variable a question's display rule and answer list name, as it names them. */
export function questionRefs(question: RawQuestion): string[] {
	return [
		...new Set([
			...(question.dependsOn ? conditionParents(question.dependsOn) : []),
			...(question.dynamicFrom ? [question.dynamicFrom.question] : [])
		])
	];
}

/** The question with every display rule and answer list reference renamed. */
export function renameRefs(question: RawQuestion, rename: (ref: string) => string): RawQuestion {
	return {
		...question,
		...(question.dependsOn ? { dependsOn: conditionWith(question.dependsOn, rename) } : {}),
		...(question.dynamicFrom
			? { dynamicFrom: { ...question.dynamicFrom, question: rename(question.dynamicFrom.question) } }
			: {})
	};
}

/**
 * The keys for one page. Every variable of the read gets one, so a rule naming a variable this level may not use
 * still reads as a name; `extra` are UUIDs the variable names that the read does not list. `selfId` leaves the
 * variable itself, and every variable that already depends on it, out of the choices.
 */
export function referencesFor(
	library: Library,
	destination: Destination | null,
	selfId: string | null,
	extra: Iterable<string> = []
): References {
	const keyById = new Map<string, string>();
	const idByKey = new Map<string, string>();
	const add = (id: string, base: string) => {
		let key = base;
		for (let n = 2; idByKey.has(key); n++) key = `${base} · ${n}`;
		keyById.set(id.toLowerCase(), key);
		idByKey.set(key, id);
	};
	for (const { variable } of library.variables) {
		const repeated = library.variables.some(
			other => other.variable.id !== variable.id && other.variable.code === variable.code
		);
		add(variable.id, repeated ? `${variable.code} · ${levelLabel(variable, library.sites)}` : variable.code);
	}
	for (const id of extra) if (!keyById.has(id.toLowerCase())) add(id, UNKNOWN);
	const eligible = destination ? eligibleParents(destination, library.variables, selfId ?? undefined) : [];
	const allowed = new Set(eligible.map(variable => keyById.get(variable.id.toLowerCase())));
	const keyOf = (id: string) => keyById.get(id.toLowerCase()) ?? id;
	return {
		earlier: pseudoQuestions(eligible).map(question => ({ ...question, id: keyOf(question.id) })),
		keyOf,
		idOf: key => idByKey.get(key) ?? key,
		allowed: key => allowed.has(key)
	};
}

/** A saved variable as the page edits it. */
export function draftOf(variable: LibraryVariable, references: References): VariableDraft {
	return {
		question: renameRefs(variableQuestion(variable), references.keyOf),
		group: variable.group,
		section: variable.section
	};
}

/**
 * A new variable before anything is typed: one answer from a short starting list, as "Add a question" makes in a
 * form, in the Record section that every form has.
 */
export function blankDraft(): VariableDraft {
	return {
		question: {
			id: "",
			code: "",
			exportColumn: "",
			act: "Record",
			label: "",
			kind: "one",
			options: [...STARTER_OPTIONS],
			columns: 2,
			source: ADDED_SOURCE
		},
		group: "",
		section: "Record"
	};
}

/** A patch as the form editor sends it: an undefined value removes the setting. */
export function applyPatch(question: RawQuestion, patch: QuestionPatch): RawQuestion {
	const next: Record<string, unknown> = { ...question };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) delete next[key];
		else next[key] = value;
	}
	return next as RawQuestion;
}

/** JSON with keys sorted and absent values dropped, so a change made and undone reads as no change. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, entry: unknown) =>
		entry && typeof entry === "object" && !Array.isArray(entry)
			? Object.fromEntries(
					Object.entries(entry)
						.filter(([, inner]) => inner !== undefined)
						.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				)
			: entry
	);
}

export function sameDraft(a: VariableDraft, b: VariableDraft): boolean {
	return canonical(a) === canonical(b);
}

/** What the page refuses to send, by field. Each is shown on its field; the first is announced. */
export type DraftProblems = Partial<
	Record<"code" | "label" | "exportColumn" | "options" | "bounds" | "rule" | "group", string>
>;

const LABEL_LIMIT = 200;
const COLUMN_LIMIT = 100;

export function draftProblems(draft: VariableDraft, references: References, isNew: boolean): DraftProblems {
	const { question } = draft;
	const problems: DraftProblems = {};
	const code = isNew ? codeProblem(question.code) : null;
	if (code) problems.code = code;
	if (question.label.trim() === "") problems.label = "Enter the question as observers read it.";
	else if ([...question.label].length > LABEL_LIMIT) problems.label = `Use ${LABEL_LIMIT} characters or fewer.`;
	const column = [...question.exportColumn.trim()].length;
	if (column === 0 || column > COLUMN_LIMIT)
		problems.exportColumn = `Enter a data column of 1 to ${COLUMN_LIMIT} characters.`;
	const options = optionsProblem(question);
	if (options) problems.options = options;
	const bounds = boundsProblem(question);
	if (bounds) problems.bounds = bounds;
	// A parent must be available wherever this variable is (LIBRARY-UI.md 4.1); the API refuses the rest.
	if (question.dynamicFrom && !references.allowed(question.dynamicFrom.question))
		problems.rule = "Its answer options can only follow variables on the same level or a higher one.";
	else if (question.dependsOn && conditionParents(question.dependsOn).some(key => !references.allowed(key)))
		problems.rule = "Its display rule can only use variables on the same level or a higher one.";
	const group = groupProblem(draft.group);
	if (group) problems.group = group;
	return problems;
}

const PROBLEM_ORDER = ["code", "label", "exportColumn", "options", "bounds", "rule", "group"] as const;

/** Which part the problem to announce is about: the first in the order the fields are shown. */
export function firstProblemKey(problems: DraftProblems): keyof DraftProblems | null {
	return PROBLEM_ORDER.find(key => problems[key]) ?? null;
}

/** The problem to announce: the first in the order the fields are shown. */
export function firstProblem(problems: DraftProblems): string | null {
	const key = firstProblemKey(problems);
	return key ? (problems[key] ?? null) : null;
}

/**
 * Where focus goes when Save finds a problem: the first control of the part the announced problem is about. The
 * answer options, number bounds and display rule have no single invalid field, so the part is marked instead
 * (`data-problem`). Null when there is no problem.
 */
export function problemTarget(problems: DraftProblems): string | null {
	const key = firstProblemKey(problems);
	return key ? `[data-problem="${key}"] :is(input:not([type="hidden"]), select, textarea, button)` : null;
}

/** The settings to send: references back to UUIDs, the data column trimmed. */
export function settingsOf(draft: VariableDraft, references: References): LibrarySettingsInput {
	return toLibrarySettings(draft.question, {
		exportColumn: draft.question.exportColumn.trim(),
		reference: key => references.idOf(key)
	});
}

/** A change's body, as the replace action takes it and `landedReplace` compares it. */
export function replaceBody(draft: VariableDraft, references: References) {
	return { group: draft.group.trim(), section: draft.section, settings: settingsOf(draft, references) };
}

/** The variables a question needs, each once, every one after the variables it needs in turn. */
function ancestorsOf(ids: readonly string[], library: Library): LibraryVariable[] {
	const byId = new Map(library.variables.map(({ variable }) => [variable.id.toLowerCase(), variable]));
	const ordered: LibraryVariable[] = [];
	const seen = new Set<string>();
	const visit = (id: string) => {
		const key = id.toLowerCase();
		const variable = byId.get(key);
		// Seen before visiting parents, so a loop the API would refuse cannot recurse forever here.
		if (!variable || seen.has(key)) return;
		seen.add(key);
		for (const parent of parentsOf(variable)) visit(parent);
		ordered.push(variable);
	};
	for (const id of ids) visit(id);
	return ordered;
}

/** The copy time on each needed variable's source tag, which is dropped at once; fixed, so renders agree. */
const COPIED = "2026-01-01T12:00:00.000Z";

/**
 * A form holding only this variable and the variables its display rule and answer list need, so the
 * observers' view asks them in order and the rule works. Each question's id is its data column, as in a form.
 */
export function observerDefinition(
	draft: VariableDraft,
	references: References,
	library: Library,
	title: string
): { readonly raw: RawDefinition; readonly focusId: string } {
	const own = draft.question;
	const ancestors = ancestorsOf(
		questionRefs(own).map(key => references.idOf(key)),
		library
	);
	const taken = new Set<string>();
	const claim = (base: string) => {
		let id = base || "question";
		for (let n = 2; taken.has(id); n++) id = `${base || "question"}_${n}`;
		taken.add(id);
		return id;
	};
	const ids = new Map<string, string>();
	for (const variable of ancestors) ids.set(variable.id, claim(variable.settings.exportColumn || variable.code));
	const questions: RawQuestion[] = ancestors.map(variable => {
		const { librarySource, ...copy } = libraryCopy(variable, COPIED, ids);
		void librarySource;
		return { ...copy, id: ids.get(variable.id) ?? copy.id };
	});
	const focusId = claim(own.exportColumn.trim());
	questions.push({
		...renameRefs(own, key => ids.get(references.idOf(key)) ?? key),
		id: focusId,
		act: draft.section as Act
	});
	return {
		raw: {
			version: "library-variable",
			columnNaming: "questionId",
			title,
			summary: "",
			source: ADDED_SOURCE,
			status: "draft",
			inclusion: "",
			knownExportCollisions: [],
			protocolNotes: [],
			questions
		},
		focusId
	};
}

const KINDS = ["one", "many", "text", "number", "dateTime"] as const;

export type VariableSettingsProps = {
	draft: VariableDraft;
	references: References;
	/** A new variable also asks for its code, which is fixed once saved. */
	isNew: boolean;
	/** The time zone a new date or time answer starts in. */
	timeZone: string;
	/** Group names already in the library, offered as the person types. */
	groups: readonly string[];
	/** What the page refuses to send; shown once the person has tried to save, or as a field changes. */
	problems: DraftProblems;
	/** What the last refusal said about a field, in the library's words. */
	refused?: Partial<Record<"code" | "group" | "section", string>>;
	onChange: (draft: VariableDraft) => void;
};

/** A field's message: its error, when there is one, replaces its hint. */
function hintOr(error: string | undefined, hint: string): { error?: string; hint?: string } {
	return error ? { error } : { hint };
}

export function VariableSettings({
	draft,
	references,
	isNew,
	timeZone,
	groups,
	problems,
	refused = {},
	onChange
}: VariableSettingsProps) {
	const id = useId();
	const { question } = draft;
	const patch = (next: QuestionPatch) => onChange({ ...draft, question: applyPatch(question, next) });
	const earlier = references.earlier;
	const choice = question.kind === "one" || question.kind === "many";
	return (
		<div className="flex min-w-0 flex-col gap-6">
			{isNew && (
				<div data-problem="code" className="min-w-0">
					<Field
						label="Code"
						htmlFor={`${id}-code`}
						{...hintOr(problems.code ?? refused.code, "Not editable after first save.")}>
						<TextInput
							value={question.code}
							autoComplete="off"
							spellCheck={false}
							className="font-mono"
							onChange={event => patch({ code: event.target.value })}
						/>
					</Field>
				</div>
			)}
			<div data-problem="label" className="min-w-0">
				<Field label="Question Text" htmlFor={`${id}-label`} error={problems.label}>
					<TextInput value={question.label} onChange={event => patch({ label: event.target.value })} />
				</Field>
			</div>
			<Field label="Instructions to Observers" htmlFor={`${id}-hint`} optional>
				<TextInput
					value={question.hint ?? ""}
					onChange={event => patch({ hint: event.target.value || undefined })}
				/>
			</Field>
			<div data-problem="exportColumn" className="min-w-0">
				<Field
					label="Data column"
					htmlFor={`${id}-column`}
					{...hintOr(problems.exportColumn, "In a form this becomes the question's ID.")}>
					<TextInput
						value={question.exportColumn}
						autoComplete="off"
						spellCheck={false}
						className="font-mono"
						// A form question's ID is its data column (C1); the observers' view uses it the same way.
						onChange={event =>
							onChange({
								...draft,
								question: { ...question, exportColumn: event.target.value, id: event.target.value }
							})
						}
					/>
				</Field>
			</div>
			<Field label="Answer format" htmlFor={`${id}-format`}>
				<Select
					value={question.kind}
					onChange={event => {
						const kind = KINDS.find(candidate => candidate === event.target.value);
						if (kind) patch(formatPatch(question, kind, timeZone));
					}}>
					{KINDS.map(kind => (
						<option key={kind} value={kind}>
							{FORMAT_LABEL[kind]}
						</option>
					))}
				</Select>
			</Field>
			{choice && (
				<div data-problem="options" className="min-w-0">
					<DynamicOptionsEditor
						question={question}
						earlier={earlier}
						readOnly={false}
						problem={problems.options}
						onChange={patch}
					/>
				</div>
			)}
			{question.kind === "number" && (
				<>
					<Field label="Number type" htmlFor={`${id}-number-mode`}>
						<Select
							value={question.numberMode ?? "integer"}
							onChange={event =>
								patch({ numberMode: event.target.value === "decimal" ? "decimal" : undefined })
							}>
							<option value="integer">Whole number</option>
							<option value="decimal">Decimal number</option>
						</Select>
					</Field>
					<div data-problem="bounds" className="min-w-0">
						<NumberBoundsEditor
							key={`bounds-${question.numberMode ?? "integer"}`}
							question={question}
							readOnly={false}
							onChange={patch}
						/>
					</div>
				</>
			)}
			{question.kind === "dateTime" && <DateTimeSettings question={question} readOnly={false} onChange={patch} />}
			{question.kind === "text" && <TextSourceSettings question={question} readOnly={false} onChange={patch} />}
			<Checkbox
				id={`${id}-required`}
				checked={question.required ?? false}
				onCheckedChange={required => patch({ required })}>
				Response required when question is visible
			</Checkbox>
			{earlier.length > 0 || question.dependsOn ? (
				<div data-problem="rule" className="min-w-0">
					<ConditionEditor question={question} earlier={earlier} readOnly={false} onChange={patch} />
				</div>
			) : (
				// The form editor's own line speaks of earlier questions in a form, which a variable has none of.
				<div className="flex min-w-0 flex-col gap-2 border-t border-rule pt-6">
					<p className="type-small font-semibold text-ink">Show this question</p>
					<p className="type-small text-ink-2">
						Always. A display rule can use variables on this level or a higher one, and the library has none
						yet.
					</p>
				</div>
			)}
			{problems.rule && (
				<p role="alert" className="type-small font-semibold text-attention">
					{problems.rule}
				</p>
			)}
			<div data-problem="group" className="min-w-0">
				<Field
					label="Group"
					htmlFor={`${id}-group`}
					{...hintOr(problems.group ?? refused.group, "Pick a group or type a new one.")}>
					<TextInput
						value={draft.group}
						list={`${id}-groups`}
						autoComplete="off"
						onChange={event => onChange({ ...draft, group: event.target.value })}
					/>
				</Field>
			</div>
			<datalist id={`${id}-groups`}>
				{groups.map(group => (
					<option key={group} value={group} />
				))}
			</datalist>
			<Field label="Form section" htmlFor={`${id}-section`} error={refused.section}>
				<Select
					value={draft.section}
					onChange={event => {
						const section = SECTIONS.find(candidate => candidate === event.target.value);
						if (section) onChange({ ...draft, section, question: { ...question, act: section as Act } });
					}}>
					{SECTIONS.map(section => (
						<option key={section} value={section}>
							{section}
						</option>
					))}
				</Select>
			</Field>
		</div>
	);
}
