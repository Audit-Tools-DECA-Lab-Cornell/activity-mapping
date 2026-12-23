import { type Condition, questionSchema, validateFormDefinition } from "@/lib/forms";
import { isCanonicalTemporalValue } from "@/lib/forms/temporal";

import { isZoneForm, questionNumber, SHARED_ACTS, toForm, ZONE_ACTS } from "../forms/model";
import { ACT_ORDER, placeQuestion, type RawDefinition, type RawQuestion } from "../forms/raw";
import type { LibraryVariable } from "./schema";

/** Pure, atomic insertion of library copies and their required ancestors into an editable draft. */

/** Why a variable cannot be added to the draft. */
export type RefusalKind =
	| "in-form"
	| "missing-parent"
	| "cycle"
	| "ambiguous-parent"
	| "parent-changed"
	| "no-data-column"
	| "data-column"
	| "observer"
	| "round"
	| "checks";

export type Refusal = {
	readonly kind: RefusalKind;
	readonly reason: string;
	/** The library variable that cannot be copied: the one picked, or a parent it brings. Its UUID. */
	readonly subject?: string;
	/** "data-column" and "observer": the draft question that already holds the column or the role. */
	readonly owner?: string;
	/**
	 * The library variable that question was copied from, when it is a copy. The question may be one this same
	 * selection adds, not yet in the draft, so this is how a sentence names it.
	 */
	readonly ownerVariable?: string;
	/** "parent-changed": the draft question whose answers the display rule needs, and the answer code it needs. */
	readonly parent?: string;
	readonly answer?: string;
	/** "parent-changed": the answer options follow the parent, rather than a display rule naming it. */
	readonly options?: boolean;
};

export type Pick =
	| {
			readonly ok: true;
			readonly question: RawQuestion;
			readonly questions: readonly RawQuestion[];
			readonly raw: RawDefinition;
	  }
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
	/**
	 * Whether adding must leave the form's round as it is (a form about play events stays one, a zone form stays a
	 * zone form). A form template keeps no round of its own content: its manager chooses the round (6.2).
	 */
	readonly keepsRound: boolean;
};

export function draftContext(raw: RawDefinition, options: { readonly keepsRound?: boolean } = {}): DraftContext {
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
		problems: new Set(validateFormDefinition(toForm(raw))),
		keepsRound: options.keepsRound ?? true
	};
}

/** An empty or null setting is left out, as an authored definition leaves it out. */
function text(value: string | null | undefined): string | undefined {
	return value ? value : undefined;
}

function given<T>(value: T | null | undefined): T | undefined {
	return value ?? undefined;
}

/** Copy settings and provenance, translating library identities to actual form question IDs. */
export function libraryCopy(
	variable: LibraryVariable,
	copiedAt = new Date().toISOString(),
	parentIds: ReadonlyMap<string, string> = new Map()
): RawQuestion {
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
		dependsOn: settings.dependsOn ? rewriteCondition(settings.dependsOn, parentIds) : undefined,
		openedBy: text(settings.openedBy),
		dynamicFrom: settings.dynamicFrom
			? {
					question: parentIds.get(settings.dynamicFrom.question) ?? settings.dynamicFrom.question,
					sets: structuredClone(settings.dynamicFrom.sets)
				}
			: undefined,
		librarySource: {
			variableId: variable.id,
			level: variable.level,
			code: variable.code,
			copiedRevision: variable.revision,
			copiedAt,
			edited: false
		},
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

/** The question that holds a column or role, and the variable it was copied from when it is a copy. */
function holder(question: RawQuestion | undefined): { owner?: string; ownerVariable?: string } {
	const variable = question?.librarySource?.variableId;
	return { owner: question?.id, ...(variable ? { ownerVariable: variable } : {}) };
}

/** Check collisions before any draft column normalization. */
function copyRefusal(draft: DraftContext, variable: LibraryVariable): Refusal | null {
	const { settings } = variable;
	const column = settings.exportColumn;
	if (column === "")
		return { kind: "no-data-column", reason: "It has no data column, so it cannot become a question in a form." };
	const owner = draft.columns.get(column);
	if (owner !== undefined)
		return {
			kind: "data-column",
			reason: `${questionName(draft.raw, owner)} already uses the data column ${column}. Two questions in a form cannot share a data column.`,
			subject: variable.id,
			...holder(draft.raw.questions[owner])
		};
	if (settings.role === "observer" && draft.observer >= 0)
		return {
			kind: "observer",
			reason: `${questionName(draft.raw, draft.observer)} already records who observed. A form has one question for that.`,
			subject: variable.id,
			...holder(draft.raw.questions[draft.observer])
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
	const dependent = raw.questions.find(
		question =>
			question.id !== id &&
			((question.dependsOn && conditionParents(question.dependsOn).includes(id)) ||
				question.dynamicFrom?.question === id)
	);
	if (dependent) return `“${dependent.label}” uses this question's answer. Remove or change its rule first.`;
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

/** The questions a display rule names, in its order. */
export function conditionParents(condition: Condition): string[] {
	if (condition.kind === "all" || condition.kind === "any") return condition.of.flatMap(conditionParents);
	return [condition.question];
}

/** The variables a variable's display rule and answer options name, by UUID, each once. */
export function parentsOf(variable: LibraryVariable): string[] {
	const { dependsOn, dynamicFrom } = variable.settings;
	return [
		...new Set([...(dependsOn ? conditionParents(dependsOn) : []), ...(dynamicFrom ? [dynamicFrom.question] : [])])
	];
}

function rewriteCondition(condition: Condition, ids: ReadonlyMap<string, string>): Condition {
	if (condition.kind === "all" || condition.kind === "any")
		return { ...condition, of: condition.of.map(part => rewriteCondition(part, ids)) };
	return { ...condition, question: ids.get(condition.question) ?? condition.question };
}

type Leaf = Exclude<Condition, { kind: "all" | "any" }>;

/**
 * The first part of a display rule that the actual, possibly edited parent snapshot no longer supports, or
 * null. Library admission rules apply to the parent as it is in this draft, not as the library holds it.
 */
function unsupportedLeaf(condition: Condition, questions: readonly RawQuestion[]): Leaf | null {
	if (condition.kind === "all" || condition.kind === "any") {
		for (const part of condition.of) {
			const leaf = unsupportedLeaf(part, questions);
			if (leaf) return leaf;
		}
		return null;
	}
	return unsupportedPart(condition, questions) ? condition : null;
}

function unsupportedPart(condition: Leaf, questions: readonly RawQuestion[]): boolean {
	const parent = questions.find(question => question.id === condition.question);
	if (!parent) return true;
	if (condition.kind === "answered") return false;
	const codes = [
		...(parent.options ?? []).map(option => option.code),
		...Object.values(parent.dynamicFrom?.sets ?? {}).flatMap(set => set.options.map(option => option.code))
	];
	if (condition.kind === "includes") return parent.kind !== "many" || !codes.includes(condition.option);
	if (parent.kind === "one") return !codes.includes(condition.option);
	if (parent.kind === "text")
		return parent.maxLength !== undefined && Array.from(condition.option).length > parent.maxLength;
	if (parent.kind === "dateTime")
		return !parent.dateTime || !isCanonicalTemporalValue(parent.dateTime, condition.option);
	return true;
}

export type Selection =
	| { readonly ok: true; readonly raw: RawDefinition; readonly questions: readonly RawQuestion[] }
	| ({ readonly ok: false } & Refusal);

/**
 * Resolve the complete selection before adding anything. Existing tagged parents retain their
 * snapshots, even if their library row was changed or deleted. Untagged questions are never adopted.
 */
export function pickVariables(
	draft: DraftContext,
	variables: readonly LibraryVariable[],
	byId: ReadonlyMap<string, LibraryVariable>,
	problemOf: (question: RawQuestion) => string | null = () => null,
	copiedAt = new Date().toISOString()
): Selection {
	const existing = new Map<string, RawQuestion[]>();
	for (const question of draft.raw.questions) {
		const id = question.librarySource?.variableId;
		if (id) existing.set(id, [...(existing.get(id) ?? []), question]);
	}
	const requested = new Map(variables.map(variable => [variable.id, variable]));
	const ordered: LibraryVariable[] = [];
	const visited = new Set<string>();
	const visiting = new Set<string>();
	const ids = new Map<string, string>();

	function visit(id: string): Refusal | null {
		const copies = existing.get(id) ?? [];
		if (copies.length > 1)
			return {
				kind: "ambiguous-parent",
				reason: "This form has more than one copy of a required library variable. Keep one copy before adding its dependent question."
			};
		if (copies.length === 1) {
			ids.set(id, copies[0].id);
			return null;
		}
		if (visited.has(id)) return null;
		if (visiting.has(id))
			return {
				kind: "cycle",
				reason: "These variables depend on each other in a loop. Their library rules need to be corrected before they can be added."
			};
		const variable = requested.get(id) ?? byId.get(id);
		if (!variable)
			return {
				kind: "missing-parent",
				reason: "A required variable is unavailable in this project's library. Refresh the library or ask a manager to check its dependencies."
			};
		visiting.add(id);
		for (const parent of parentsOf(variable)) {
			const refusal = visit(parent);
			if (refusal) return refusal;
		}
		visiting.delete(id);
		visited.add(id);
		ids.set(id, variable.settings.exportColumn);
		ordered.push(variable);
		return null;
	}
	for (const variable of requested.values()) {
		if (existing.has(variable.id))
			return {
				ok: false,
				kind: "in-form",
				reason: `${variable.code} is already in this form. Its copy is identified by its library source, even after renaming.`,
				subject: variable.id
			};
		const refusal = visit(variable.id);
		if (refusal) return { ok: false, ...refusal };
	}

	const finalQuestions = [...draft.raw.questions, ...ordered.map(variable => libraryCopy(variable, copiedAt, ids))];
	if (
		draft.keepsRound &&
		draft.raw.questions.length > 0 &&
		draft.zone !== isZoneForm({ questions: finalQuestions })
	) {
		// The first variable that turns the form: about play out of a zone form, about a zone into a form that
		// asks about nothing else. Record questions belong to every form, so they turn nothing.
		const turns = draft.zone
			? ordered.find(variable => !ZONE_ACTS.has(variable.section) && !SHARED_ACTS.has(variable.section))
			: ordered.find(variable => ZONE_ACTS.has(variable.section));
		return {
			ok: false,
			kind: "round",
			reason: draft.zone
				? `This form asks only about a zone, so map packages use it for the Inventory round. A ${turns?.section} question would make it a form about play events.`
				: `A ${turns?.section} question would leave this form asking only about a zone, so map packages would use it for the Inventory round instead. Start a separate form for the Inventory round.`,
			...(turns ? { subject: turns.id } : {})
		};
	}
	let raw = draft.raw;
	const added: RawQuestion[] = [];
	for (const variable of ordered) {
		const refusal = copyRefusal(draftContext(raw), variable);
		if (refusal) return { ok: false, ...refusal };
		if (
			Object.values(variable.settings.dynamicFrom?.sets ?? {}).some(
				set => set.exportColumn !== variable.settings.exportColumn
			)
		)
			return {
				ok: false,
				kind: "data-column",
				reason: `${variable.code}'s option sets must use its data column ${variable.settings.exportColumn}. Correct the library variable before adding it.`,
				subject: variable.id
			};
		const question = libraryCopy(variable, copiedAt, ids);
		if (!questionSchema.safeParse(question).success || problemOf(question) !== null)
			return { ok: false, kind: "checks", reason: CHECKS, subject: variable.id };
		const leaf = question.dependsOn ? unsupportedLeaf(question.dependsOn, raw.questions) : null;
		if (leaf)
			return {
				ok: false,
				kind: "parent-changed",
				reason: `A parent question does not support ${variable.code}'s display rule. Restore the required answer or correct the rule before adding it.`,
				subject: variable.id,
				parent: leaf.question,
				...(leaf.kind === "answered" ? {} : { answer: leaf.option })
			};
		// Answer options that follow a copy already in this form need it to stay a single choice with an
		// answer for each of their option sets, as the form's checks require.
		const from = variable.settings.dynamicFrom;
		const source =
			from && existing.has(from.question)
				? raw.questions.find(entry => entry.id === ids.get(from.question))
				: undefined;
		if (from && source) {
			const codes = new Set((source.options ?? []).map(option => option.code));
			const missing = source.kind === "one" ? Object.keys(from.sets).find(key => !codes.has(key)) : undefined;
			if (source.kind !== "one" || missing !== undefined)
				return {
					ok: false,
					kind: "parent-changed",
					reason: `A parent question in this form no longer has the answers ${variable.code}'s answer options follow.`,
					subject: variable.id,
					parent: source.id,
					options: true,
					...(missing === undefined ? {} : { answer: missing })
				};
		}
		// Section placement takes precedence except where it would put a child before a parent.
		const placed = placeQuestion(raw, question);
		const at = placed.questions.findIndex(entry => entry.id === question.id);
		const parentQuestions = parentsOf(variable).map(id => ids.get(id));
		const after = placed.questions.findLastIndex(entry => parentQuestions.includes(entry.id));
		if (at <= after) {
			const questions = placed.questions.filter(entry => entry !== question);
			questions.splice(after, 0, question);
			raw = { ...placed, questions };
		} else raw = placed;
		const problems = validateFormDefinition(toForm(raw)).filter(problem => !draft.problems.has(problem));
		if (problems.length) {
			const changed = parentsOf(variable).some(id => existing.has(id));
			return {
				ok: false,
				kind: changed ? "parent-changed" : "checks",
				reason: changed
					? `A parent question in this form no longer supports ${variable.code}'s rule. ${problems[0]}`
					: CHECKS,
				subject: variable.id
			};
		}
		added.push(question);
	}
	// The editor selects the first new row in the form's resulting order.
	const addedIds = new Set(added.map(question => question.id));
	return { ok: true, raw, questions: raw.questions.filter(question => addedIds.has(question.id)) };
}

export function pickVariable(
	draft: DraftContext,
	variable: LibraryVariable,
	byId: ReadonlyMap<string, LibraryVariable>,
	problemOf: (question: RawQuestion) => string | null = () => null,
	copiedAt = new Date().toISOString()
): Pick {
	const result = pickVariables(draft, [variable], byId, problemOf, copiedAt);
	if (!result.ok) return result;
	const question = result.questions.find(question => question.librarySource?.variableId === variable.id);
	if (!question) return { ok: false, kind: "checks", reason: CHECKS };
	return { ...result, question };
}

export function refusalOf(
	draft: DraftContext,
	variable: LibraryVariable,
	byId: ReadonlyMap<string, LibraryVariable>
): Refusal | null {
	const result = pickVariable(draft, variable, byId);
	if (result.ok) return null;
	const { ok, ...refusal } = result;
	void ok;
	return refusal;
}
