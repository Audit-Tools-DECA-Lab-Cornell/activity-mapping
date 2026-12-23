import type { components } from "@/lib/api/schema";
import type { Condition } from "@/lib/forms";

import type { RawQuestion } from "../forms/raw";
import { libraryCopy } from "./pick";
import type { LibraryVariable } from "./schema";

/**
 * A question's settings as the library stores them, and back (LIBRARY-UI.md 4.1, 5.3). The API takes settings
 * only if they survive its own parse and re-dump unchanged, so a stray key, a `null` or a form-only field (`id`,
 * `code`, `act`, `librarySource`) refuses the whole save. The body is therefore built from a list of known keys,
 * never by spreading a question. Pure, so the unit tests load it directly.
 */

export type LibrarySettingsInput = components["schemas"]["LibrarySettings-Input"];
type ConditionInput = components["schemas"]["Condition-Input"];

/** Every setting the API accepts, and nothing else. A question's other fields stay in the form. */
export const LIBRARY_SETTING_KEYS = [
	"label",
	"exportColumn",
	"kind",
	"source",
	"hint",
	"options",
	"required",
	"columns",
	"role",
	"numberMode",
	"valueSource",
	"dateTime",
	"dependsOn",
	"openedBy",
	"dynamicFrom",
	"placeholder",
	"rows",
	"maxLength",
	"min",
	"max",
	"protocolFlag",
	"optionsPending"
] as const satisfies readonly (keyof LibrarySettingsInput)[];

type SettingKey = (typeof LIBRARY_SETTING_KEYS)[number];

/** These four are always sent, even empty, so the API's own check names a blank one instead of a missing one. */
const ALWAYS = new Set<SettingKey>(["label", "exportColumn", "kind", "source"]);

export type SettingsContext = {
	/** The variable's data column. A question saved from a form uses its ID (C1); its option sets use the same. */
	readonly exportColumn: string;
	/** The library identity for a question a display rule or answer list names: a UUID, or `new:<key>`. */
	readonly reference: (formRef: string) => string;
};

function condition(rule: Condition, reference: (formRef: string) => string): ConditionInput {
	switch (rule.kind) {
		case "all":
		case "any":
			return { kind: rule.kind, of: rule.of.map(part => condition(part, reference)) };
		case "answered":
			return { kind: rule.kind, question: reference(rule.question) };
		case "equals":
		case "notEquals":
		case "includes":
			return { kind: rule.kind, question: reference(rule.question), option: rule.option };
	}
}

const option = ({ code, label }: { readonly code: string; readonly label: string }) => ({ code, label });

function setting(question: RawQuestion, key: SettingKey, { exportColumn, reference }: SettingsContext): unknown {
	switch (key) {
		case "exportColumn":
			return exportColumn;
		case "options": {
			const choice = question.kind === "one" || question.kind === "many";
			return question.options && (choice || question.options.length > 0)
				? question.options.map(option)
				: undefined;
		}
		case "dateTime": {
			const config = question.dateTime;
			if (!config) return undefined;
			// A default date order or clock the form left out stays out, rather than being stored as chosen.
			return {
				mode: config.mode,
				...(config.dateFormat ? { dateFormat: config.dateFormat } : {}),
				...(config.timeFormat ? { timeFormat: config.timeFormat } : {}),
				timeZone: config.timeZone
			};
		}
		case "dependsOn":
			return question.dependsOn ? condition(question.dependsOn, reference) : undefined;
		case "dynamicFrom": {
			const from = question.dynamicFrom;
			if (!from) return undefined;
			const sets = Object.entries(from.sets).map(([answer, set]) => [
				answer,
				{ code: set.code, exportColumn, label: set.label, options: set.options.map(option) }
			]);
			return { question: reference(from.question), sets: Object.fromEntries(sets) };
		}
		default:
			return question[key];
	}
}

/** Absent, in the API's terms. JSON would turn a number that is not finite into `null`, which it refuses. */
function absent(value: unknown): boolean {
	return (
		value === undefined || value === null || value === "" || (typeof value === "number" && !Number.isFinite(value))
	);
}

/**
 * The settings to send for a question. Unset, empty and `null` values are left out; option and set objects are
 * rebuilt with exactly their own keys; every display rule question, nested ones included, and the question an
 * answer list follows go through `reference`.
 */
export function toLibrarySettings(question: RawQuestion, context: SettingsContext): LibrarySettingsInput {
	const settings: Record<string, unknown> = {};
	for (const key of LIBRARY_SETTING_KEYS) {
		const value = setting(question, key, context);
		if (ALWAYS.has(key) || !absent(value)) settings[key] = value;
	}
	// The generated type marks the date order and clock required because the API defaults them; both may be left out.
	return settings as LibrarySettingsInput;
}

/**
 * A variable as the question the form editor's pieces edit. Unlike a copy into a form it has no source tag, and
 * its display rule keeps naming variables by UUID: on the variable page there is no form to translate them to.
 */
export function variableQuestion(variable: LibraryVariable): RawQuestion {
	const { librarySource, ...question } = libraryCopy(variable);
	void librarySource;
	return question;
}

/** A variable code, as the API checks it. Question IDs added in a form can start with a digit, so they fail it. */
export const CODE = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;

export function codeProblem(code: string): string | null {
	return CODE.test(code) ? null : "Start with a letter, then use letters, digits, - or _ (up to 100).";
}

/** Groups are sent trimmed, so they are checked trimmed, counting characters as the API does. */
export function groupProblem(group: string): string | null {
	const length = [...group.trim()].length;
	return length >= 1 && length <= 100 ? null : "Use 1 to 100 characters.";
}
