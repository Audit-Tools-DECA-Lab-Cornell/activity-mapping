export * from "./definition";
export * from "./engine";

import type { FormDefinition } from "./definition";
import {
	FORM_SCHEMA_VERSION,
	formDefinitionSchema,
	UnknownSchemaVersionError,
	validateFormDefinition
} from "./definition";

/**
 * Parses and validates an unknown value as a form definition, without throwing. For an
 * in-browser editor that must show every problem — parse issues and structural ones alike —
 * rather than crash on bad input.
 */
export function loadDefinition(input: unknown): {
	form: FormDefinition | null;
	problems: readonly string[];
} {
	const parsed = formDefinitionSchema.safeParse(input);
	if (!parsed.success) {
		const problems = parsed.error.issues.map(issue => {
			const path = issue.path.join(".");
			return path === "" ? issue.message : `${path}: ${issue.message}`;
		});
		return { form: null, problems };
	}
	const problems = validateFormDefinition(parsed.data);
	return { form: problems.length === 0 ? parsed.data : null, problems };
}

/** The one authoring rule a published version may predate: a number question's minimum above its maximum. */
function invertedBoundsProblem(question: FormDefinition["questions"][number]): string | null {
	return question.kind === "number" &&
		question.min !== undefined &&
		question.max !== undefined &&
		question.min > question.max
		? `"${question.id}" has a minimum greater than its maximum.`
		: null;
}

/**
 * Parses a stored definition for reading its records, with the `schema_version` the API served beside it.
 * Like `parseServedDefinition`, but an authoring rule added after the version was published does not refuse
 * it, as the API's `StoredCanonicalDefinition` reads it: only problems that make it impossible to interpret.
 * `definition.ts` is shared with the collector byte for byte, so the authoring rule is set aside here.
 */
export function parseHistoricalDefinition(schemaVersion: unknown, input: unknown): FormDefinition {
	if (schemaVersion !== FORM_SCHEMA_VERSION) throw new UnknownSchemaVersionError(schemaVersion);
	const form = formDefinitionSchema.parse(input);
	const authoringOnly = new Set(form.questions.map(invertedBoundsProblem).filter(problem => problem !== null));
	const problems = validateFormDefinition(form).filter(problem => !authoringOnly.has(problem));
	if (problems.length > 0) throw new Error(`Form "${form.version}" cannot be read: ${problems.join(" ")}`);
	return form;
}
