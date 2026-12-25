import type { Condition } from "@/lib/forms/definition";
import { type DateTimeConfig, formatTemporalValue } from "@/lib/forms/temporal";

/**
 * Reading a stored record's answers against the form version it was collected with. Definitions arrive in
 * the canonical `questions` shape (`contracts/form-definition.schema.json`, `lib/forms/definition.ts`), with
 * labels, option labels, conditions and dynamic option sets, after `parseHistoricalDefinition` has accepted
 * their schema version.
 *
 * `readDefinition` turns one into a model, read leniently: a historical definition is shown as it is,
 * never refused because a display detail is missing. Always label a record with its own `form_version`,
 * never with the newest version.
 */

export type AnswerKind = "one" | "many" | "text" | "number" | "dateTime";
export type FormOption = { readonly code: string; readonly label: string };
export type OptionSet = {
	readonly code: string;
	readonly exportColumn: string;
	readonly label: string;
	readonly options: readonly FormOption[];
};

export type FormQuestion = {
	readonly id: string;
	/** The variable code in the source workbook. */
	readonly code: string;
	/** The analysis column; empty when the source supplied none. */
	readonly exportColumn: string;
	readonly label: string;
	/** "Play", "Climate", …; null when the question names none. */
	readonly act: string | null;
	readonly kind: AnswerKind;
	readonly options: readonly FormOption[];
	readonly dynamicFrom: { readonly question: string; readonly sets: Readonly<Record<string, OptionSet>> } | null;
	readonly dependsOn: Condition | null;
	readonly required: boolean;
	readonly dateTime?: DateTimeConfig;
};

export type FormProtocolNote = { readonly id: string; readonly title: string; readonly detail: string };

export type FormModel = {
	readonly version: string | null;
	readonly title: string | null;
	readonly questions: readonly FormQuestion[];
	readonly protocolNotes: readonly FormProtocolNote[];
};

export type AnswerRow = {
	readonly questionId: string;
	/** The question as the observer saw it (a dynamic set's own label when one applied). */
	readonly label: string;
	/** The answer in words: option labels, the text, the number. */
	readonly value: string;
	/** The stored value, untouched. */
	readonly raw: unknown;
	readonly act: string | null;
	/** False for an answer whose question is not in the definition; it is still shown, after the rest. */
	readonly known: boolean;
};

export const NOT_ANSWERED = "Not answered";

/* ── Reading a definition ─────────────────────────────────────────────────── */

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const nonEmpty = (value: unknown): string | undefined => {
	const found = text(value)?.trim();
	return found ? found : undefined;
};

/** "play_type_1" → "Play type 1"; "Rel_Round" → "Rel round". For an id or key that carries no label. */
export function humanize(code: string): string {
	const words = code
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.split(/[_\s-]+/)
		.filter(Boolean)
		.map(word => word.toLowerCase());
	if (words.length === 0) return code;
	const sentence = words.join(" ");
	return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function readOptions(value: unknown): FormOption[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap(option => {
		if (!isRecord(option)) return [];
		const code = nonEmpty(option.code);
		return code ? [{ code, label: nonEmpty(option.label) ?? code }] : [];
	});
}

function readSets(value: unknown): Record<string, OptionSet> {
	if (!isRecord(value)) return {};
	const sets: Record<string, OptionSet> = {};
	for (const [key, set] of Object.entries(value)) {
		if (!isRecord(set)) continue;
		sets[key] = {
			code: nonEmpty(set.code) ?? key,
			exportColumn: text(set.exportColumn) ?? "",
			label: nonEmpty(set.label) ?? humanize(key),
			options: readOptions(set.options)
		};
	}
	return sets;
}

const KINDS = new Set<AnswerKind>(["one", "many", "text", "number", "dateTime"]);

function readQuestion(value: unknown): FormQuestion | null {
	if (!isRecord(value)) return null;
	const id = nonEmpty(value.id);
	if (!id) return null;
	const kind = text(value.kind);
	const dynamic = isRecord(value.dynamicFrom) ? value.dynamicFrom : null;
	const parent = dynamic ? nonEmpty(dynamic.question) : undefined;
	return {
		id,
		code: nonEmpty(value.code) ?? id,
		exportColumn: text(value.exportColumn) ?? "",
		label: nonEmpty(value.label) ?? humanize(id),
		act: nonEmpty(value.act) ?? null,
		kind: kind && KINDS.has(kind as AnswerKind) ? (kind as AnswerKind) : "text",
		options: readOptions(value.options),
		dynamicFrom: dynamic && parent ? { question: parent, sets: readSets(dynamic.sets) } : null,
		dependsOn: isRecord(value.dependsOn) ? (value.dependsOn as Condition) : null,
		required: value.required === true,
		...(isRecord(value.dateTime) &&
		typeof value.dateTime.timeZone === "string" &&
		["date", "time", "dateTime"].includes(String(value.dateTime.mode))
			? {
					dateTime: {
						mode: value.dateTime.mode as DateTimeConfig["mode"],
						timeZone: value.dateTime.timeZone,
						dateFormat:
							value.dateTime.dateFormat === "monthFirst" || value.dateTime.dateFormat === "dayFirst"
								? value.dateTime.dateFormat
								: "iso",
						timeFormat: value.dateTime.timeFormat === "12h" ? "12h" : "24h"
					}
				}
			: {})
	};
}

function readNotes(value: unknown): FormProtocolNote[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap(note => {
		if (!isRecord(note)) return [];
		const title = nonEmpty(note.title);
		const detail = nonEmpty(note.detail);
		return title && detail ? [{ id: nonEmpty(note.id) ?? title, title, detail }] : [];
	});
}

const EMPTY_MODEL: FormModel = { version: null, title: null, questions: [], protocolNotes: [] };
const models = new WeakMap<object, FormModel>();

/** One model for a definition's `questions`. Never throws. */
export function readDefinition(definition: unknown): FormModel {
	if (!isRecord(definition)) return EMPTY_MODEL;
	const cached = models.get(definition);
	if (cached) return cached;
	const questions = Array.isArray(definition.questions) ? definition.questions : [];
	const read = questions.map(readQuestion);
	const seen = new Set<string>();
	const model: FormModel = {
		version: nonEmpty(definition.version) ?? null,
		title: nonEmpty(definition.title) ?? null,
		questions: read.filter((question): question is FormQuestion => {
			if (!question || seen.has(question.id)) return false;
			seen.add(question.id);
			return true;
		}),
		protocolNotes: readNotes(definition.protocolNotes)
	};
	models.set(definition, model);
	return model;
}

export function findQuestion(definition: unknown, questionId: string): FormQuestion | undefined {
	return readDefinition(definition).questions.find(question => question.id === questionId);
}

/** A question's own options and every option its dynamic sets can supply, each code once. */
export function allOptions(question: FormQuestion): FormOption[] {
	const byCode = new Map<string, FormOption>();
	for (const option of question.options) byCode.set(option.code, option);
	for (const set of Object.values(question.dynamicFrom?.sets ?? {}))
		for (const option of set.options) if (!byCode.has(option.code)) byCode.set(option.code, option);
	return [...byCode.values()];
}

/** The question's label, or the id in words when the definition does not have it. */
export function questionLabel(definition: unknown, questionId: string): string {
	return findQuestion(definition, questionId)?.label ?? humanize(questionId);
}

/** The first single-choice question about play: what Reports counts as "play type". */
export function playTypeQuestion(definition: unknown): FormQuestion | undefined {
	return readDefinition(definition).questions.find(question => question.act === "Play" && question.kind === "one");
}

/* ── Labelling answers ────────────────────────────────────────────────────── */

/** Whether a stored value is an answer at all: not missing, null, blank or an empty list. */
export function isAnswered(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	if (typeof value === "string") return value.trim() !== "";
	if (Array.isArray(value)) return value.length > 0;
	return true;
}

function labelOf(code: unknown, options: readonly FormOption[]): string {
	if (typeof code !== "string") return formatScalar(code);
	return options.find(option => option.code === code)?.label ?? code;
}

const INTEGER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function formatScalar(value: unknown): string {
	if (value === undefined || value === null) return NOT_ANSWERED;
	if (typeof value === "boolean") return value ? "Yes" : "No";
	if (typeof value === "number") return Number.isSafeInteger(value) ? INTEGER.format(value) : String(value);
	if (typeof value === "string") return value;
	return JSON.stringify(value);
}

function formatValue(value: unknown, options: readonly FormOption[]): string {
	if (!isAnswered(value)) return NOT_ANSWERED;
	if (Array.isArray(value)) return value.map(entry => labelOf(entry, options)).join(", ");
	if (typeof value === "string") return labelOf(value, options);
	return formatScalar(value);
}

/**
 * One answer in words: an option's label (or labels, joined with commas), the text, the number, "Yes" or
 * "No". An option code the definition does not know is shown as stored. A missing or empty answer reads
 * "Not answered". Pass the record's other answers to pick a dynamic option set by its parent's answer.
 */
export function answerLabel(
	definition: unknown,
	questionId: string,
	value: unknown,
	answers?: Readonly<Record<string, unknown>>
): string {
	const question = findQuestion(definition, questionId);
	if (!question) return formatValue(value, []);
	const set = answers ? dynamicSet(question, answers) : undefined;
	return typeof value === "string" && question.dateTime
		? formatTemporalValue(question.dateTime, value)
		: formatValue(value, set ? set.options : allOptions(question));
}

function dynamicSet(question: FormQuestion, answers: Readonly<Record<string, unknown>>): OptionSet | undefined {
	if (!question.dynamicFrom) return undefined;
	const parent = answers[question.dynamicFrom.question];
	return typeof parent === "string" ? question.dynamicFrom.sets[parent] : undefined;
}

/** Mirrors `evaluate` in `lib/forms/engine.ts`, over stored values. An unknown condition shows the question. */
function holds(condition: Condition, answers: Readonly<Record<string, unknown>>): boolean {
	switch (condition.kind) {
		case "answered":
			return isAnswered(answers[condition.question]);
		case "equals":
			return answers[condition.question] === condition.option;
		case "notEquals":
			return answers[condition.question] !== condition.option;
		case "includes": {
			const value = answers[condition.question];
			return Array.isArray(value) && value.includes(condition.option);
		}
		case "all":
			return Array.isArray(condition.of) && condition.of.every(part => holds(part, answers));
		case "any":
			return Array.isArray(condition.of) && condition.of.some(part => holds(part, answers));
		default:
			return true;
	}
}

/**
 * A record's answers in the order the form asks them, each labelled as the observer saw it. Questions the
 * record's earlier answers hid, and questions left unanswered, are skipped. Answers whose question the
 * definition does not have are kept, after the rest, under their id in words.
 */
export function answerRows(definition: unknown, answers: Readonly<Record<string, unknown>>): AnswerRow[] {
	const model = readDefinition(definition);
	const active: Record<string, unknown> = {};
	const rows: AnswerRow[] = [];
	for (const question of model.questions) {
		if (question.dependsOn && !holds(question.dependsOn, active)) continue;
		const value = answers[question.id];
		if (value !== undefined) active[question.id] = value;
		if (!isAnswered(value)) continue;
		const set = dynamicSet(question, active);
		rows.push({
			questionId: question.id,
			label: set?.label ?? question.label,
			value:
				typeof value === "string" && question.dateTime
					? formatTemporalValue(question.dateTime, value)
					: formatValue(value, set ? set.options : allOptions(question)),
			raw: value,
			act: question.act,
			known: true
		});
	}
	const known = new Set(model.questions.map(question => question.id));
	for (const [id, value] of Object.entries(answers)) {
		if (known.has(id) || !isAnswered(value)) continue;
		rows.push({
			questionId: id,
			label: humanize(id),
			value: formatValue(value, []),
			raw: value,
			act: null,
			known: false
		});
	}
	return rows;
}
