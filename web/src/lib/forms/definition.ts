import { z } from "zod";

// Kept self-contained because the schema generator imports this file directly in Node.
function isTimeZone(value: string): boolean {
	if (/^[+-]/.test(value)) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
		return true;
	} catch (error) {
		if (error instanceof RangeError) return false;
		throw error;
	}
}

/**
 * A versioned form definition: stable identifiers, labels, constraints and a restricted
 * condition format, as required by `docs/Janet-Test-Form-Scope.md`.
 *
 * Conditions are data, never code. Workbook rule text is carried as provenance and is never
 * executed. Every reference is validated before a definition is used.
 */

export const ACTS = ["Child", "Social", "Play", "Setting", "Climate", "Inventory", "Record"] as const;
export type Act = (typeof ACTS)[number];

export type Condition =
	| { readonly kind: "answered"; readonly question: string }
	| { readonly kind: "equals"; readonly question: string; readonly option: string }
	| { readonly kind: "notEquals"; readonly question: string; readonly option: string }
	| { readonly kind: "includes"; readonly question: string; readonly option: string }
	| { readonly kind: "all"; readonly of: readonly Condition[] }
	| { readonly kind: "any"; readonly of: readonly Condition[] };

const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
	z.union([
		z.object({ kind: z.literal("answered"), question: z.string().min(1) }),
		z.object({
			kind: z.literal("equals"),
			question: z.string().min(1),
			option: z.string().min(1),
		}),
		z.object({
			kind: z.literal("notEquals"),
			question: z.string().min(1),
			option: z.string().min(1),
		}),
		z.object({
			kind: z.literal("includes"),
			question: z.string().min(1),
			option: z.string().min(1),
		}),
		z.object({ kind: z.literal("all"), of: z.array(conditionSchema).min(1) }),
		z.object({ kind: z.literal("any"), of: z.array(conditionSchema).min(1) }),
	]),
);

export const optionSchema = z.object({
	/** Stable identifier stored in the record. Provisional until the workbook codes are approved. */
	code: z.string().min(1),
	label: z.string().min(1),
});
export type Option = Readonly<z.infer<typeof optionSchema>>;

const optionSetSchema = z.object({
	code: z.string().min(1),
	exportColumn: z.string(),
	label: z.string().min(1),
	options: z.array(optionSchema).min(1),
});

const librarySourceSchema = z.strictObject({
	// A terminal lookahead rejects a trailing newline in generated-schema validators too.
	variableId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/),
	level: z.enum(["universal", "organization", "project", "site"]),
	code: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,99}(?![\s\S])/),
	copiedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
	copiedAt: z.intersection(
		z.iso.datetime(),
		z.string().regex(/^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?Z(?![\s\S])/),
	),
	edited: z.boolean(),
});
export type LibrarySource = Readonly<z.infer<typeof librarySourceSchema>>;

export const questionSchema = z.object({
	id: z.string().min(1),
	/** The variable code in the source workbook. */
	code: z.string().min(1),
	/** The analysis column. Empty when the source has not supplied one — never invented here. */
	exportColumn: z.string(),
	act: z.enum(ACTS),
	label: z.string().min(1),
	hint: z.string().min(1).optional(),
	kind: z.enum(["one", "many", "text", "number", "dateTime"]),
	role: z.literal("observer").optional(),
	numberMode: z.enum(["integer", "decimal"]).optional(),
	valueSource: z.enum(["manual", "accountId", "observerCode", "captureTime"]).optional(),
	dateTime: z
		.object({
			mode: z.enum(["date", "time", "dateTime"]),
			dateFormat: z.enum(["iso", "monthFirst", "dayFirst"]).default("iso"),
			timeFormat: z.enum(["12h", "24h"]).default("24h"),
			timeZone: z.string().min(1),
		})
		.optional(),
	options: z.array(optionSchema).default([]),
	/** Preferred option columns on a wide panel. Narrow layouts reduce this. */
	columns: z.number().int().min(1).max(4).default(1),
	required: z.boolean().default(false),
	dependsOn: conditionSchema.optional(),
	/** Human sentence shown on a question a previous answer revealed. */
	openedBy: z.string().min(1).optional(),
	/** Option sets chosen by another question's answer, e.g. a play subtype from a play type. */
	dynamicFrom: z.object({ question: z.string().min(1), sets: z.record(z.string(), optionSetSchema) }).optional(),
	placeholder: z.string().min(1).optional(),
	rows: z.number().int().min(1).max(8).optional(),
	maxLength: z.number().int().min(1).optional(),
	/** Finite bounds; omitted numberMode retains safe-integer semantics. */
	min: z.number().optional(),
	max: z.number().optional(),
	/** Where this field comes from in the source workbook. */
	source: z.string().min(1),
	librarySource: librarySourceSchema.optional(),
	/** An unresolved protocol decision. Surfaced in the UI; never silently shipped. */
	protocolFlag: z.string().min(1).optional(),
	/** Set when the source has not supplied the option list yet. */
	optionsPending: z.string().min(1).optional(),
});
export type Question = Readonly<z.infer<typeof questionSchema>>;

/** Observer identity is independent of the answer's dataset column. */
export function isObserverQuestion(
	question: Pick<Question, "kind" | "role" | "exportColumn" | "valueSource">,
	columnNaming: FormDefinition["columnNaming"],
): boolean {
	return (
		question.kind === "text" &&
		(question.valueSource === undefined || question.valueSource === "manual") &&
		(question.role === "observer" || (columnNaming !== "questionId" && question.exportColumn === "observer"))
	);
}

export const protocolNoteSchema = z.object({
	id: z.string().min(1),
	title: z.string().min(1),
	detail: z.string().min(1),
	source: z.string().min(1),
});
export type ProtocolNote = Readonly<z.infer<typeof protocolNoteSchema>>;

export const formDefinitionSchema = z.object({
	columnNaming: z.literal("questionId").optional(),
	version: z.string().min(1),
	title: z.string().min(1),
	summary: z.string().min(1),
	source: z.string().min(1),
	/** Only a published version may be uploaded; the API must accept it first. */
	status: z.enum(["draft", "published"]),
	/** Records the explicit inclusion decision, per the Janet scope document. */
	inclusion: z.string().min(1),
	/** Export columns the source reuses for two fields. Listed so validation stays meaningful. */
	knownExportCollisions: z.array(z.string()).default([]),
	protocolNotes: z.array(protocolNoteSchema).default([]),
	questions: z.array(questionSchema).min(1),
});
export type FormDefinition = Readonly<z.infer<typeof formDefinitionSchema>>;

export type AnswerValue = string | number | readonly string[];
export type Answers = Readonly<Record<string, AnswerValue>>;

function referencedQuestions(condition: Condition): readonly string[] {
	switch (condition.kind) {
		case "all":
		case "any":
			return condition.of.flatMap(referencedQuestions);
		default:
			return [condition.question];
	}
}

/** Every question a question depends on, through conditions and dynamic option sets. */
export function dependencies(question: Question): readonly string[] {
	const fromCondition = question.dependsOn ? referencedQuestions(question.dependsOn) : [];
	return question.dynamicFrom ? [...fromCondition, question.dynamicFrom.question] : [...fromCondition];
}

/**
 * Structural problems that must be resolved before a definition is used: duplicate
 * identifiers, colliding export columns, dangling references and dependency cycles.
 */
/**
 * The option codes a question can actually hold, including the ones its dynamic sets supply.
 * Null when the source has not supplied the list yet, so a condition on it cannot be checked.
 */
function declaredOptionCodes(question: Question): ReadonlySet<string> | null {
	if (question.optionsPending !== undefined) return null;
	if (question.kind !== "one" && question.kind !== "many") return null;
	const codes = new Set(question.options.map((option) => option.code));
	if (question.dynamicFrom)
		for (const set of Object.values(question.dynamicFrom.sets))
			for (const option of set.options) codes.add(option.code);
	return codes.size > 0 ? codes : null;
}

/**
 * A condition that names an option the question cannot hold would never match, silently hiding
 * or revealing the wrong questions. Catch it here rather than in the field.
 */
function conditionProblems(
	owner: string,
	condition: Condition,
	byId: ReadonlyMap<string, Question>,
): readonly string[] {
	if (condition.kind === "all" || condition.kind === "any")
		return condition.of.flatMap((part) => conditionProblems(owner, part, byId));
	const target = byId.get(condition.question);
	if (!target || condition.kind === "answered") return [];
	const problems: string[] = [];
	if (condition.kind === "includes" && target.kind !== "many")
		problems.push(`"${owner}" tests whether "${target.id}" includes an option, but it is not a multi-select.`);
	if (condition.kind !== "includes" && target.kind === "many")
		problems.push(`"${owner}" compares "${target.id}" to a single option, but it holds several. Use includes.`);
	const codes = declaredOptionCodes(target);
	if (codes && !codes.has(condition.option))
		problems.push(
			`"${owner}" tests "${target.id}" against "${condition.option}", which is not one of its options.`,
		);
	return problems;
}

function invertedBounds(question: Question): boolean {
	return (
		question.kind === "number" && question.min !== undefined && question.max !== undefined && question.min > question.max
	);
}

/** Authoring eligibility: every structural problem, plus bounds a new or edited form may not have. */
export function validateFormDefinition(form: FormDefinition): readonly string[] {
	return [
		...structuralProblems(form),
		...form.questions
			.filter(invertedBounds)
			.map((question) => `"${question.id}" has a minimum greater than its maximum.`),
	];
}

/**
 * What makes a definition impossible to interpret at all. A published version is immutable, so one saved
 * before an authoring rule existed (a number question whose minimum exceeds its maximum) is still read for
 * its records, as the API's `StoredCanonicalDefinition` does.
 */
export function structuralProblems(form: FormDefinition): readonly string[] {
	const problems: string[] = [];
	const byId = new Map<string, Question>();
	for (const question of form.questions) {
		if (byId.has(question.id)) problems.push(`Duplicate question id "${question.id}".`);
		byId.set(question.id, question);
	}

	if (form.questions.filter((question) => question.role === "observer").length > 1)
		problems.push("Only one question can have the observer role.");

	const columns = new Map<string, string>();
	const allowed = new Set(form.knownExportCollisions);
	for (const question of form.questions) {
		if (question.exportColumn === "") continue;
		const owner = columns.get(question.exportColumn);
		if (owner !== undefined && !allowed.has(question.exportColumn))
			problems.push(
				`Export column "${question.exportColumn}" is claimed by both "${owner}" and "${question.id}".`,
			);
		columns.set(question.exportColumn, question.id);
	}

	for (const question of form.questions) {
		if (
			form.columnNaming === "questionId" &&
			(question.exportColumn !== question.id ||
				Object.values(question.dynamicFrom?.sets ?? {}).some((set) => set.exportColumn !== question.id))
		)
			problems.push(`"${question.id}" requires question-ID export columns.`);
		if (question.role === "observer" && question.kind !== "text")
			problems.push(`"${question.id}" requires text for the observer role.`);
		if (question.numberMode !== undefined && question.kind !== "number")
			problems.push(`"${question.id}" has numberMode but is not a number question.`);
		if (
			(question.valueSource === "accountId" || question.valueSource === "observerCode") &&
			question.kind !== "text"
		)
			problems.push(`"${question.id}" requires text for its automatic source.`);
		if (question.valueSource === "captureTime" && question.kind !== "dateTime")
			problems.push(`"${question.id}" requires dateTime for captureTime.`);
		if (question.kind === "dateTime" && question.dateTime === undefined)
			problems.push(`"${question.id}" requires dateTime configuration.`);
		if (question.kind !== "dateTime" && question.dateTime !== undefined)
			problems.push(`"${question.id}" carries dateTime configuration on another kind.`);
		if (question.dateTime !== undefined && !isTimeZone(question.dateTime.timeZone))
			problems.push(`"${question.id}" has an invalid IANA time zone.`);
		for (const bound of [question.min, question.max])
			if (
				bound !== undefined &&
				(!Number.isFinite(bound) || (question.numberMode !== "decimal" && !Number.isSafeInteger(bound)))
			)
				problems.push(`"${question.id}" has an invalid number bound.`);
		if (question.optionsPending !== undefined && question.required)
			problems.push(`"${question.id}" is required but its option list has not been supplied.`);
		const isChoice = question.kind === "one" || question.kind === "many";
		if (isChoice && question.options.length === 0 && !question.dynamicFrom)
			if (question.optionsPending === undefined)
				problems.push(`"${question.id}" is a choice question with no options.`);
		if (!isChoice && question.options.length > 0)
			problems.push(`"${question.id}" is not a choice question but carries options.`);

		if (question.dependsOn) problems.push(...conditionProblems(question.id, question.dependsOn, byId));

		for (const reference of dependencies(question)) {
			const target = byId.get(reference);
			if (!target) {
				problems.push(`"${question.id}" references unknown question "${reference}".`);
				continue;
			}
			if (form.questions.indexOf(target) > form.questions.indexOf(question))
				problems.push(`"${question.id}" depends on "${reference}", which is authored after it.`);
		}

		const dynamic = question.dynamicFrom;
		if (!dynamic) continue;
		const parent = byId.get(dynamic.question);
		if (!parent) continue;
		if (parent.kind !== "one")
			problems.push(`"${question.id}" takes options from "${parent.id}", which is not a single choice.`);
		const parentCodes = new Set(parent.options.map((option) => option.code));
		for (const key of Object.keys(dynamic.sets))
			if (!parentCodes.has(key))
				problems.push(`"${question.id}" has an option set for "${key}", which "${parent.id}" cannot answer.`);
	}

	problems.push(...cycles(form, byId));
	return problems;
}

function cycles(form: FormDefinition, byId: ReadonlyMap<string, Question>): readonly string[] {
	const visiting = new Set<string>();
	const settled = new Set<string>();
	const found: string[] = [];
	const walk = (id: string, trail: readonly string[]): void => {
		if (settled.has(id)) return;
		if (visiting.has(id)) {
			found.push(`Dependency cycle: ${[...trail, id].join(" → ")}.`);
			return;
		}
		visiting.add(id);
		const question = byId.get(id);
		if (question) for (const reference of dependencies(question)) walk(reference, [...trail, id]);
		visiting.delete(id);
		settled.add(id);
	};
	for (const question of form.questions) walk(question.id, []);
	return found;
}

/**
 * The form schema version this build reads. It travels beside a definition (the `schema_version`
 * the API serves with it), never inside it. A new version is a forward migration of every stored
 * definition and a new number here, so a build reads one version and never two.
 */
export const FORM_SCHEMA_VERSION = 3;

/** The stable rejection code that lets a screen prompt the user to update the app. */
export const UNKNOWN_SCHEMA_VERSION = "unknown_schema_version";

/** A form arrived in a schema version this build does not read. It is refused, never guessed at. */
export class UnknownSchemaVersionError extends Error {
	readonly code = UNKNOWN_SCHEMA_VERSION;
	readonly schemaVersion: unknown;

	constructor(schemaVersion: unknown) {
		super(`This build reads form schema version ${FORM_SCHEMA_VERSION} only.`);
		this.name = "UnknownSchemaVersionError";
		this.schemaVersion = schemaVersion;
	}
}

/** Matches on the stable code rather than the class, which a bundler's transpiled classes can break. */
export function isUnknownSchemaVersion(error: unknown): error is UnknownSchemaVersionError {
	return typeof error === "object" && error !== null && "code" in error && error.code === UNKNOWN_SCHEMA_VERSION;
}

/** Parses and validates a definition, refusing to return an unusable one. */
export function parseFormDefinition(input: unknown): FormDefinition {
	const form = formDefinitionSchema.parse(input);
	const problems = validateFormDefinition(form);
	if (problems.length > 0) throw new Error(`Form "${form.version}" cannot be used: ${problems.join(" ")}`);
	return form;
}

/**
 * Parses a stored definition for reading its records, with the `schema_version` the API served beside it.
 * Like `parseServedDefinition`, but only structural problems refuse it, never authoring rules.
 */
export function parseHistoricalDefinition(schemaVersion: unknown, input: unknown): FormDefinition {
	if (schemaVersion !== FORM_SCHEMA_VERSION) throw new UnknownSchemaVersionError(schemaVersion);
	const form = formDefinitionSchema.parse(input);
	const problems = structuralProblems(form);
	if (problems.length > 0) throw new Error(`Form "${form.version}" cannot be read: ${problems.join(" ")}`);
	return form;
}

/**
 * Parses a definition together with the `schema_version` the API served beside it. A version this
 * build does not read, or none at all, is refused before the definition is looked at.
 */
export function parseServedDefinition(schemaVersion: unknown, input: unknown): FormDefinition {
	if (schemaVersion !== FORM_SCHEMA_VERSION) throw new UnknownSchemaVersionError(schemaVersion);
	return parseFormDefinition(input);
}
