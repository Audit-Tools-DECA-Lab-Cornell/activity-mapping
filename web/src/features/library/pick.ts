import { questionSchema, validateFormDefinition } from "@/lib/forms";

import { isZoneForm, questionNumber, toForm, ZONE_ACTS } from "../forms/model";
import { ACT_ORDER, placeQuestion, type RawDefinition, type RawQuestion } from "../forms/raw";
import { ruleText, variableName } from "./model";
import type { LibraryVariable } from "./schema";

/**
 * Adding one library variable to a form draft (WEB-73): the first step of the picker in LIBRARY-UI.md 5.1.
 * Pure: given the draft as the editor holds it and one variable, whether the variable can be added and,
 * when it can, the draft with its copy in place. The editor's usual Save stores it; nothing here writes.
 *
 * Until form schema 3 brings the source tag, a copy carries the variable's free-text `source` and nothing
 * else that points back at the library: no tag, no tracked use. So nothing here recognises a question as a
 * copy of a variable, by tag, code or data column. A second variable on a data column the form already has is
 * refused because two questions cannot share a data column, whichever question holds it.
 */

/** Why a variable cannot be added to the draft. */
export type RefusalKind =
	| "display-rule"
	| "follows-answer"
	| "no-data-column"
	| "data-column"
	| "observer"
	| "round"
	| "checks";

export type Refusal = { readonly kind: RefusalKind; readonly reason: string };

export type Pick =
	| { readonly ok: true; readonly question: RawQuestion; readonly raw: RawDefinition }
	| ({ readonly ok: false } & Refusal);

/** What the refusals read from the draft, worked out once for every row of the list. */
export type DraftContext = {
	readonly raw: RawDefinition;
	/** Each question ID and data column in the draft, dynamic option sets' included, with the question's index. */
	readonly columns: ReadonlyMap<string, number>;
	/** The index of the question that records who observed; -1 when there is none. */
	readonly observer: number;
	/** Whether the draft asks only about a zone, so a map package names it for the Inventory round. */
	readonly zone: boolean;
	/** What the form's checks already find in the draft, so a copy is judged only on what it adds. */
	readonly problems: ReadonlySet<string>;
};

export function draftContext(raw: RawDefinition): DraftContext {
	const columns = new Map<string, number>();
	raw.questions.forEach((question, index) => {
		const held = [
			question.id,
			question.exportColumn,
			...Object.values(question.dynamicFrom?.sets ?? {}).map(set => set.exportColumn)
		];
		for (const column of held) if (column !== "" && !columns.has(column)) columns.set(column, index);
	});
	return {
		raw,
		columns,
		observer: raw.questions.findIndex(question => question.role === "observer"),
		zone: isZoneForm(raw),
		problems: new Set(validateFormDefinition(toForm(raw)))
	};
}

/** An empty or null setting is left out, as an authored definition leaves it out. */
function text(value: string | null | undefined): string | undefined {
	return value ? value : undefined;
}

function given<T>(value: T | null | undefined): T | undefined {
	return value ?? undefined;
}

/**
 * The question a variable becomes (LIBRARY-UI.md C1): its ID and its data column are the variable's data
 * column, its code is the variable's code and its section is the variable's Form section. The wording, the
 * format, the option codes, the other settings and the free-text source are copied as stored. A display
 * rule and options that follow another answer are never copied here: such a variable is refused before
 * it is copied, and a "note when shown" belongs to a display rule, so a copy without one has none.
 */
export function libraryCopy(variable: LibraryVariable): RawQuestion {
	const { settings } = variable;
	const column = settings.exportColumn;
	const optional: Partial<RawQuestion> = {
		hint: text(settings.hint),
		kind: settings.kind,
		role: given(settings.role),
		numberMode: given(settings.numberMode),
		valueSource: given(settings.valueSource),
		dateTime: settings.dateTime
			? {
					mode: settings.dateTime.mode,
					...(settings.dateTime.dateFormat ? { dateFormat: settings.dateTime.dateFormat } : {}),
					...(settings.dateTime.timeFormat ? { timeFormat: settings.dateTime.timeFormat } : {}),
					timeZone: settings.dateTime.timeZone
				}
			: undefined,
		options: settings.options?.length ? settings.options.map(({ code, label }) => ({ code, label })) : undefined,
		columns: given(settings.columns),
		required: given(settings.required),
		placeholder: text(settings.placeholder),
		rows: given(settings.rows),
		maxLength: given(settings.maxLength),
		min: given(settings.min),
		max: given(settings.max),
		source: settings.source,
		protocolFlag: text(settings.protocolFlag),
		optionsPending: text(settings.optionsPending)
	};
	const question: Record<string, unknown> = {
		id: column,
		code: variable.code,
		exportColumn: column,
		act: variable.section,
		label: settings.label
	};
	for (const [key, value] of Object.entries(optional)) if (value !== undefined) question[key] = value;
	return question as RawQuestion;
}

function questionName(raw: RawDefinition, index: number): string {
	const question = raw.questions[index];
	return `Question ${questionNumber(index)}, “${question?.label.trim() || question?.id || ""}”,`;
}

/**
 * Why the variable cannot be added to this draft, or null when nothing stops it. Cheap, so the list asks it of
 * every row; `pickVariable` adds the checks that need the copy itself.
 */
export function refusalOf(
	draft: DraftContext,
	variable: LibraryVariable,
	byId: ReadonlyMap<string, LibraryVariable>
): Refusal | null {
	const { settings } = variable;
	if (settings.dependsOn)
		return {
			kind: "display-rule",
			reason: `${ruleText(settings.dependsOn, byId)}. A variable with a display rule needs the variable its rule names in the form too, and adding the two together is not available yet.`
		};
	if (settings.dynamicFrom)
		return {
			kind: "follows-answer",
			reason: `Its options follow the answer to ${variableName(settings.dynamicFrom.question, byId)}. A variable like this needs that variable in the form too, and adding the two together is not available yet.`
		};
	const column = settings.exportColumn;
	if (column === "")
		return { kind: "no-data-column", reason: "It has no data column, so it cannot become a question in a form." };
	const owner = draft.columns.get(column);
	if (owner !== undefined)
		return {
			kind: "data-column",
			reason: `${questionName(draft.raw, owner)} already uses the data column ${column}. Two questions in a form cannot share a data column.`
		};
	if (settings.role === "observer" && draft.observer >= 0)
		return {
			kind: "observer",
			reason: `${questionName(draft.raw, draft.observer)} already records who observed. A form has one question for that.`
		};
	if (
		draft.raw.questions.length > 0 &&
		draft.zone !== isZoneForm({ questions: [...draft.raw.questions, libraryCopy(variable)] })
	)
		return {
			kind: "round",
			reason: draft.zone
				? `This form asks only about a zone, so map packages use it for the Inventory round. A ${variable.section} question would make it a form about play events.`
				: `A ${variable.section} question would leave this form asking only about a zone, so map packages would use it for the Inventory round instead. Start an inventory form from the Zone inventory template.`
		};
	return null;
}

/**
 * Why a question cannot be removed from the draft now, or null. Removing a question must leave the form's round
 * as it is, as adding a copy does (`refusalOf`): in a draft whose only question is in the Record section, Age1
 * and then Climate3 can both be added, and removing Age1 afterwards would leave a form that asks only about a
 * zone. Only a copy added from the library can change the round this way: "Add a question" adds to the Record
 * section, which every form shares. `removable` says which questions the editor offers to remove; the refusal
 * says to remove the zone questions first only when every one of them can be.
 */
export function removalRefusal(
	raw: RawDefinition,
	id: string,
	removable: (question: RawQuestion) => boolean = () => false
): string | null {
	const rest = { questions: raw.questions.filter(question => question.id !== id) };
	if (rest.questions.length === raw.questions.length || rest.questions.length === 0) return null;
	const zone = isZoneForm(raw);
	if (isZoneForm(rest) === zone) return null;
	if (zone)
		return "Removing it would leave this form with no question about a zone, so it would become a form about play events and map packages could no longer use it for the Inventory round.";
	const reason =
		"Removing it would leave this form asking only about a zone, so map packages would use it for the Inventory round instead.";
	const about = rest.questions.filter(question => ZONE_ACTS.has(question.act));
	if (!about.every(removable)) return reason;
	const sections = ACT_ORDER.filter(act => about.some(question => question.act === act));
	return `${reason} Remove the questions in the ${sections.join(" and ")} section${sections.length > 1 ? "s" : ""} first.`;
}

const CHECKS = "Its settings do not pass the checks every form question must pass, so it cannot be added.";

/**
 * The draft with the variable's copy at the end of its Form section, or why it cannot be added. Beyond
 * `refusalOf`, the copy must be a valid question and must add no problem to the form's checks, so adding
 * from the library never produces a draft that cannot be saved. `problemOf` is the editor's own check of a
 * question (`saveProblem`), which lives with its settings screen.
 */
export function pickVariable(
	draft: DraftContext,
	variable: LibraryVariable,
	byId: ReadonlyMap<string, LibraryVariable>,
	problemOf: (question: RawQuestion) => string | null = () => null
): Pick {
	const refusal = refusalOf(draft, variable, byId);
	if (refusal) return { ok: false, ...refusal };
	const question = libraryCopy(variable);
	if (!questionSchema.safeParse(question).success || problemOf(question) !== null)
		return { ok: false, kind: "checks", reason: CHECKS };
	const raw = placeQuestion(draft.raw, question);
	if (validateFormDefinition(toForm(raw)).some(problem => !draft.problems.has(problem)))
		return { ok: false, kind: "checks", reason: CHECKS };
	return { ok: true, question, raw };
}
