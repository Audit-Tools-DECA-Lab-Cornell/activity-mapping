import { PRODUCT_NAME } from "@/lib/brand";
import type { Condition, LibrarySource } from "@/lib/forms";
import type { Failure } from "@/lib/workspace/types";

import { type RawDefinition, type RawQuestion, withEditedSource } from "../forms/raw";
import {
	type CreateItem,
	type LevelChoice,
	mayName,
	settingsOf,
	type VariableDraft,
	type WritableLevel
} from "./authoring";
import { LEVEL_LABEL } from "./model";
import { conditionParents } from "./pick";
import type { LibraryVariable } from "./schema";
import { type LibraryLoad, retryHelps } from "./source";

/**
 * "Save to library" on a form question (LIBRARY-UI.md 5.3, contract "Atomic Save to library"): which questions
 * its display rule needs and whether they are already in a library, the one unsaved parent that may be saved
 * alongside it (C4), the create request's two items, the source tags the questions carry afterwards, and what
 * to show when the library's reply was lost. Pure, so the unit tests load it directly.
 *
 * A question's rule names other questions of the form by ID; a variable's names variables by UUID. A parent
 * copied from the library is named by its tag's UUID; a parent saved in the same request is named
 * `new:parent`. Nothing here changes the form: the tags are stored by the next ordinary draft save.
 */

export const PARENT_KEY = "parent";
export const CHILD_KEY = "child";

/** The questions of the form a question's display rule and answer options name, by ID, each once. */
export function namedQuestions(question: RawQuestion): string[] {
	return [
		...new Set([
			...(question.dependsOn ? conditionParents(question.dependsOn) : []),
			...(question.dynamicFrom ? [question.dynamicFrom.question] : [])
		])
	];
}

/** The variable a form question is a saved copy of, when the library still lists it. */
function libraryVariableOf(question: RawQuestion, byId: ReadonlyMap<string, LibraryVariable>): LibraryVariable | null {
	const id = question.librarySource?.variableId;
	return id ? (byId.get(id) ?? null) : null;
}

/** The answer codes a rule asks of a parent, so a library parent that lost one is caught before sending. */
function answersAsked(condition: Condition | undefined, parentId: string): string[] {
	if (!condition) return [];
	if (condition.kind === "all" || condition.kind === "any")
		return condition.of.flatMap(part => answersAsked(part, parentId));
	return condition.question === parentId && condition.kind !== "answered" ? [condition.option] : [];
}

function answersOf(variable: LibraryVariable): Set<string> {
	return new Set([
		...(variable.settings.options ?? []).map(option => option.code),
		...Object.values(variable.settings.dynamicFrom?.sets ?? {}).flatMap(set =>
			set.options.map(option => option.code)
		)
	]);
}

export type ParentPlan =
	/** No display rule and no options that follow another answer. */
	| { readonly kind: "standalone" }
	/** Every question the rule needs is a library variable this level may name. */
	| { readonly kind: "ready"; readonly ids: ReadonlyMap<string, string> }
	/** One question the rule needs is in no library: the ticked box offers to save it too, on the same level. */
	| { readonly kind: "with-parent"; readonly parent: RawQuestion; readonly ids: ReadonlyMap<string, string> }
	/** Two unsaved questions, or an unsaved one that needs another: "Save Play type 1 to the library first". */
	| { readonly kind: "parent-first"; readonly parent: RawQuestion }
	/** The rule names a variable on a lower level: offer that level instead. */
	| {
			readonly kind: "lower-level";
			readonly parent: LibraryVariable;
			readonly level: WritableLevel;
			readonly siteId: string | null;
	  }
	/** The library's copy of a parent no longer has an answer the rule needs. */
	| { readonly kind: "parent-differs"; readonly parent: LibraryVariable; readonly answer: string };

/**
 * What saving `question` to `target` needs (5.3, C4). At most one parent comes along, and only to the same level;
 * a rule may never point at a variable on a lower level, so the plan offers that level instead.
 */
export function parentPlan(
	question: RawQuestion,
	raw: RawDefinition,
	byId: ReadonlyMap<string, LibraryVariable>,
	target: Pick<LevelChoice, "level" | "siteId">
): ParentPlan {
	const named = namedQuestions(question);
	if (named.length === 0) return { kind: "standalone" };
	const owner = { level: target.level, site_id: target.siteId };
	const ids = new Map<string, string>();
	const unsaved: RawQuestion[] = [];
	for (const name of named) {
		const parentQuestion = raw.questions.find(candidate => candidate.id === name);
		if (!parentQuestion) continue;
		const variable = libraryVariableOf(parentQuestion, byId);
		if (!variable) {
			unsaved.push(parentQuestion);
			continue;
		}
		if (!mayName(owner, variable)) {
			const level = variable.level === "universal" ? "organization" : variable.level;
			return { kind: "lower-level", parent: variable, level, siteId: variable.site_id ?? null };
		}
		// A choice parent's answers are its option codes; a text or date parent's are literals the library checks.
		if (variable.settings.kind === "one" || variable.settings.kind === "many") {
			const answers = answersOf(variable);
			const missing = answersAsked(question.dependsOn, name).find(answer => !answers.has(answer));
			if (missing) return { kind: "parent-differs", parent: variable, answer: missing };
		}
		ids.set(name, variable.id);
	}
	if (unsaved.length === 0) return { kind: "ready", ids };
	const [parent] = unsaved;
	if (!parent) return { kind: "ready", ids };
	if (unsaved.length > 1) return { kind: "parent-first", parent };
	// The parent's own rule may name library variables, but no second unsaved question.
	for (const name of namedQuestions(parent)) {
		const grand = raw.questions.find(candidate => candidate.id === name);
		const variable = grand ? libraryVariableOf(grand, byId) : null;
		if (!variable || !mayName(owner, variable)) return { kind: "parent-first", parent };
		ids.set(name, variable.id);
	}
	return { kind: "with-parent", parent, ids };
}

/** The sentence the dialog shows for a plan, in place of or beside the parent box (5.3). */
export function planSentence(plan: ParentPlan, question: RawQuestion): string | null {
	switch (plan.kind) {
		case "standalone":
		case "ready":
			return null;
		case "with-parent":
			return `Also save ${plan.parent.label}, which this question's display rule needs`;
		case "parent-first":
			return `Save ${plan.parent.label} to the library first, or save this question without its rule.`;
		case "lower-level":
			return `${plan.parent.code} is in the ${LEVEL_LABEL[plan.parent.level]} library, so this question can be saved there or lower, not here. Save it to the ${LEVEL_LABEL[plan.level]} library instead.`;
		case "parent-differs":
			return `${question.label}'s display rule needs the answer “${plan.answer}”, which the library's ${plan.parent.code} no longer has. Save it without its rule, or change the rule first.`;
	}
}

function rewrite(condition: Condition, ids: ReadonlyMap<string, string>): Condition {
	if (condition.kind === "all" || condition.kind === "any")
		return { ...condition, of: condition.of.map(part => rewrite(part, ids)) };
	return { ...condition, question: ids.get(condition.question) ?? condition.question };
}

/**
 * The question as a variable's settings, its rule naming variables: library parents by UUID, the parent saved
 * with it as `new:parent`. Without its rule (`keepRule` false), options that followed another answer become one
 * list, so the question still offers every answer it could.
 */
function asVariableQuestion(question: RawQuestion, ids: ReadonlyMap<string, string>, keepRule: boolean): RawQuestion {
	const base: RawQuestion = { ...question, exportColumn: question.id };
	if (!keepRule) {
		const { dependsOn, openedBy, dynamicFrom, ...rest } = base;
		void dependsOn;
		void openedBy;
		if (!dynamicFrom) return rest;
		const options = new Map<string, { code: string; label: string }>();
		for (const set of Object.values(dynamicFrom.sets))
			for (const option of set.options) if (!options.has(option.code)) options.set(option.code, option);
		return { ...rest, options: [...options.values()] };
	}
	return {
		...base,
		...(base.dependsOn ? { dependsOn: rewrite(base.dependsOn, ids) } : {}),
		...(base.dynamicFrom
			? {
					dynamicFrom: {
						...base.dynamicFrom,
						question: ids.get(base.dynamicFrom.question) ?? base.dynamicFrom.question,
						sets: Object.fromEntries(
							Object.entries(base.dynamicFrom.sets).map(([key, set]) => [
								key,
								{ ...set, exportColumn: question.id }
							])
						)
					}
				}
			: {})
	};
}

export type SaveChoice = {
	readonly target: Pick<LevelChoice, "level" | "siteId">;
	readonly group: string;
	/** The code for the question being saved; its parent keeps its own code. */
	readonly code: string;
	/** Whether the ticked box stands: save the parent too. Unticked, the question is saved without its rule. */
	readonly withParent: boolean;
};

/**
 * The items of `POST {P|O}/variables` (1 or 2, contract "Endpoints"): the parent first when it comes along, then
 * the question. The variable's data column is the question's ID (C1). Returns null for a plan that cannot be
 * saved with its rule, unless the choice drops the rule.
 */
export function saveItems(question: RawQuestion, plan: ParentPlan, choice: SaveChoice): CreateItem[] | null {
	const item = (clientKey: string, code: string, source: RawQuestion): CreateItem => ({
		client_key: clientKey,
		level: choice.target.level,
		...(choice.target.level === "site" && choice.target.siteId ? { site_id: choice.target.siteId } : {}),
		code: code.trim(),
		group: choice.group.trim(),
		section: source.act,
		settings: settingsOf(source)
	});
	switch (plan.kind) {
		case "standalone":
			return [item(CHILD_KEY, choice.code, asVariableQuestion(question, new Map(), false))];
		case "ready":
			return [item(CHILD_KEY, choice.code, asVariableQuestion(question, plan.ids, true))];
		case "with-parent": {
			if (!choice.withParent)
				return [item(CHILD_KEY, choice.code, asVariableQuestion(question, new Map(), false))];
			const ids = new Map(plan.ids);
			ids.set(plan.parent.id, `new:${PARENT_KEY}`);
			return [
				item(PARENT_KEY, plan.parent.code, asVariableQuestion(plan.parent, plan.ids, true)),
				item(CHILD_KEY, choice.code, asVariableQuestion(question, ids, true))
			];
		}
		case "parent-first":
		case "parent-differs":
			return choice.withParent
				? null
				: [item(CHILD_KEY, choice.code, asVariableQuestion(question, new Map(), false))];
		case "lower-level":
			return null;
	}
}

/**
 * The source tag a saved question carries afterwards (contract "Copies, source tags"): the new variable's
 * identity, level, code and revision, and `edited: false`. The question itself is otherwise unchanged; the tag
 * is stored by the next ordinary draft save.
 */
export function savedTag(
	variable: Pick<LibraryVariable, "id" | "level" | "code" | "revision">,
	savedAt: string
): LibrarySource {
	return {
		variableId: variable.id,
		level: variable.level,
		code: variable.code,
		copiedRevision: variable.revision,
		copiedAt: savedAt,
		edited: false
	};
}

/**
 * After a create whose reply was lost: the variables now in the destination library with the codes the request
 * used, for the manager to inspect before the question is tagged with one (contract "Endpoints"). A matching code
 * proves nothing by itself, so nothing is adopted without the manager choosing it.
 */
export function adoptionCandidates(
	variables: readonly LibraryVariable[],
	target: Pick<VariableDraft, "level" | "siteId">,
	codes: readonly string[]
): LibraryVariable[] {
	const wanted = new Set(codes.map(code => code.trim()));
	return variables.filter(
		variable =>
			variable.level === target.level &&
			(target.level !== "site" || variable.site_id === target.siteId) &&
			wanted.has(variable.code)
	);
}

/** One variable a save sent: its code, and the question it was made from, as it was then. */
export type SentVariable = {
	readonly clientKey: string;
	readonly code: string;
	readonly sent: RawQuestion;
	/** That question's ID in the form now: it follows a rename. */
	readonly questionId: string;
};

/** What a save sends, question by question, in the order of its items. */
export function sentVariables(
	items: readonly CreateItem[],
	question: RawQuestion,
	plan: ParentPlan
): readonly SentVariable[] {
	return items.map(item => {
		const clientKey = String(item.client_key);
		const sent = clientKey === PARENT_KEY && plan.kind === "with-parent" ? plan.parent : question;
		return { clientKey, code: String(item.code), sent, questionId: sent.id };
	});
}

/** A question that was sent, and the library's variable it is now a copy of. */
export type LinkedVariable = SentVariable & { readonly variable: LibraryVariable };

/**
 * The draft with each of these questions carrying its new source tag. A question changed since it was sent is no
 * longer what the library holds, so its copy is marked edited, as the same change after the link would mark it.
 */
export function linkQuestions(raw: RawDefinition, linked: readonly LinkedVariable[], savedAt: string): RawDefinition {
	const tags = new Map<string, LibrarySource>();
	for (const { questionId, sent, variable } of linked) {
		const now = raw.questions.find(question => question.id === questionId);
		const tag = savedTag(variable, savedAt);
		if (now) tags.set(questionId, withEditedSource({ ...sent, librarySource: tag }, now).librarySource ?? tag);
	}
	return tagQuestions(raw, tags);
}

/* ── A save whose answer never came back ──────────────────────────────────── */

/**
 * A Save to library whose answer never came back. Its variables may be in the library, and only the manager may say
 * that they are, so the form editor keeps it, whichever question is on screen and whether or not the dialog is
 * open, until its questions are linked or saved again. It names the library it was sent to, not one chosen since,
 * and keeps what was typed, for the dialog to open with.
 */
export type LostSave = Pick<SaveChoice, "group" | "withParent"> & {
	readonly target: LevelChoice;
	/** In the order sent: the parent first when it came along, then the question. */
	readonly variables: readonly SentVariable[];
};

/** The unanswered save a question was sent in, if any. */
export function lostSaveOf(saves: readonly LostSave[], questionId: string): LostSave | null {
	return saves.find(save => save.variables.some(variable => variable.questionId === questionId)) ?? null;
}

/**
 * The unanswered saves without these questions: linked to a variable, sent again, or removed from the form, where
 * a later question given the same ID is a different one.
 */
export function withoutSent(saves: readonly LostSave[], questionIds: Iterable<string>): readonly LostSave[] {
	const ids = new Set(questionIds);
	return saves
		.map(save => ({ ...save, variables: save.variables.filter(variable => !ids.has(variable.questionId)) }))
		.filter(save => save.variables.length > 0);
}

/** The unanswered saves with this one. A question sent again is checked in its latest save only. */
export function withLostSave(saves: readonly LostSave[], lost: LostSave): readonly LostSave[] {
	return [
		...withoutSent(
			saves,
			lost.variables.map(variable => variable.questionId)
		),
		lost
	];
}

/** The unanswered saves after a question's ID changed. */
export function renamedInLostSaves(saves: readonly LostSave[], from: string, to: string): readonly LostSave[] {
	return saves.map(save => ({
		...save,
		variables: save.variables.map(variable =>
			variable.questionId === from ? { ...variable, questionId: to } : variable
		)
	}));
}

export type LostCheck =
	| { readonly kind: "checking" }
	| { readonly kind: "unchecked"; readonly failure: Failure }
	/** What the library it was sent to holds with the codes it sent, in the order sent. */
	| { readonly kind: "read"; readonly found: readonly LinkedVariable[]; readonly missing: readonly SentVariable[] };

/**
 * What the library says about an unanswered save. The editor reads the library again as it records one, so a list
 * that is not being read again was read after the save was sent.
 */
export function checkLostSave(lost: LostSave, load: LibraryLoad): LostCheck {
	if (load.status === "failed") return { kind: "unchecked", failure: load.failure };
	if (load.status !== "done" || load.refreshing) return { kind: "checking" };
	if (load.refreshFailure) return { kind: "unchecked", failure: load.refreshFailure };
	const variables = load.library.variables.map(entry => entry.variable);
	const found: LinkedVariable[] = [];
	const missing: SentVariable[] = [];
	for (const sent of lost.variables) {
		const [variable] = adoptionCandidates(variables, lost.target, [sent.code]);
		if (variable) found.push({ ...sent, variable });
		else missing.push(sent);
	}
	return { kind: "read", found, missing };
}

/** What the dialog says about an unanswered save, and what it offers. */
export type LostSaveNote = {
	readonly message: string;
	/** What the library it was sent to holds now, for the manager to judge. */
	readonly now: string | null;
	/** The variables to link when the manager says they are the ones saved. */
	readonly use: readonly LinkedVariable[];
	/** What linking them is called. */
	readonly useLabel: string;
	/** Whether reading the library again may still settle it. */
	readonly again: boolean;
};

/** An unanswered save as the dialog puts it. Nothing is linked without being chosen, and never half of a pair. */
export function lostSaveNote(lost: LostSave, check: LostCheck): LostSaveNote {
	const unanswered = `${PRODUCT_NAME} did not confirm the save`;
	const nothing = { now: null, use: [], useLabel: "" };
	if (check.kind === "checking") return { ...nothing, message: `${unanswered}. Checking the library…`, again: false };
	if (check.kind === "unchecked")
		return {
			...nothing,
			message: `${unanswered}, and the library could not be read. ${check.failure.message}`,
			again: retryHelps(check.failure)
		};
	const { found, missing } = check;
	const library = `the ${lost.target.label} library`;
	const none = `no variable with the code ${missing.map(each => each.code).join(" or ")}`;
	if (found.length === 0)
		return { ...nothing, message: `${unanswered}, and ${library} has ${none}. Save again.`, again: true };
	const codes = found.map(each => each.code).join(" and ");
	const has = `The ${lost.target.label} library now has ${codes}${missing.length > 0 ? `, but ${none}` : ""}.`;
	const message = `${unanswered}. Check the library below before you try again.`;
	if (missing.length > 0)
		return {
			...nothing,
			message,
			now: `${has} The two are saved together, so check the Library page before you save again.`,
			again: true
		};
	const one = found.length === 1;
	return {
		message,
		now: `${has} If ${one ? "it is the one" : "they are the ones"} you saved, use ${one ? "it for this question" : "them for their questions"}.`,
		use: found,
		useLabel: `Use ${codes} for ${one ? "this question" : "their questions"}`,
		again: false
	};
}

/** The draft with each tagged question carrying its new source tag. The draft's next ordinary save stores them. */
export function tagQuestions(raw: RawDefinition, tags: ReadonlyMap<string, LibrarySource>): RawDefinition {
	return {
		...raw,
		questions: raw.questions.map(question =>
			tags.has(question.id) ? { ...question, librarySource: tags.get(question.id) } : question
		)
	};
}
