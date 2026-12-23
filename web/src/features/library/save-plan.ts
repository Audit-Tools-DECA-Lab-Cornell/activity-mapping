import type { components } from "@/lib/api/schema";
import type { LibrarySource } from "@/lib/forms";

import { references } from "../forms/operations";
import type { RawDefinition, RawQuestion } from "../forms/raw";
import { type Destination, parentAllowed, requiredVariables } from "./levels";
import { levelLabel } from "./model";
import { listWords } from "./panel";
import type { Library, LibraryVariable } from "./schema";
import { toLibrarySettings } from "./settings";
import type { LibraryLoad } from "./source";

/**
 * Save to library (LIBRARY-UI.md 5.3, C4): what saving a form question would send, decided before anything is
 * sent. A display rule or answer list names other questions in the form, and the library must name the same
 * parents by their library identity, so each parent is either already linked to a variable the library lists,
 * or saved in the same request. One unsaved parent at most travels with the question, a parent must suit the
 * question's level, and the question, that parent and every variable they need must each have their own data
 * column (DB-23). Pure, so the unit tests load it directly.
 */

export type VariableCreate = components["schemas"]["VariableCreate"];

/** The request's own names for its rows. The question's rule names the parent as `new:parent`. */
export const QUESTION_KEY = "question";
export const PARENT_KEY = "parent";

/** Form question IDs of linked parents, to the lowercase UUIDs of the variables they are copies of. */
type Linked = ReadonlyMap<string, string>;

export type SavePlan =
	/** Every parent is linked and suits the level, or there is none: the question is saved on its own. */
	| {
			readonly kind: "plain";
			readonly question: RawQuestion;
			readonly destination: Destination;
			readonly linked: Linked;
	  }
	/** One parent is not in a library. It is offered alongside, ticked, to the same level and group. */
	| {
			readonly kind: "parent";
			readonly question: RawQuestion;
			readonly destination: Destination;
			readonly linked: Linked;
			readonly parent: RawQuestion;
			/** The question's answers follow the parent, so it is saved with it and cannot be left out. */
			readonly required: boolean;
	  }
	/**
	 * Two parents are not in a library, or the one parent needs an unsaved question of its own: `first` is to be
	 * saved first. The question may still be saved without its display rule, unless its answers follow an unsaved
	 * question, in which case nothing can be sent yet.
	 */
	| {
			readonly kind: "first";
			readonly question: RawQuestion;
			readonly destination: Destination;
			readonly linked: Linked;
			readonly first: RawQuestion;
			readonly withoutRule: boolean;
	  }
	/**
	 * A linked parent is on a lower level than the one chosen, or another site's. `offer` is the highest level that
	 * suits every linked parent, or null when none does (parents on two different sites).
	 */
	| {
			readonly kind: "lower";
			readonly question: RawQuestion;
			readonly destination: Destination;
			readonly parent: RawQuestion;
			readonly variable: LibraryVariable;
			readonly offer: Destination | null;
	  }
	/** A parent carries a source tag but the library has not been read, so whether it is still linked is unknown. */
	| { readonly kind: "unchecked"; readonly question: RawQuestion; readonly destination: Destination }
	/**
	 * Two of the variables this save would need together share a data column, which the library refuses (DB-23):
	 * the question (its ID is its data column), the parent saved with it, or a library variable either needs,
	 * however indirectly. As with "first", the question may still be saved without its display rule when that
	 * clears the clash (`withoutRule`); otherwise nothing can be sent until a data column changes. `reason` says
	 * why in a sentence the dialog can show as it is.
	 */
	| {
			readonly kind: "column";
			readonly question: RawQuestion;
			readonly destination: Destination;
			readonly linked: Linked;
			readonly column: string;
			/** Who holds `column`, the question first, then its parent, then library variables as their rules reach them. */
			readonly holders: readonly ColumnHolder[];
			readonly reason: string;
			readonly withoutRule: boolean;
	  };

/** One holder of a shared data column, with the name a sentence gives it. */
export type ColumnHolder =
	| { readonly kind: "question"; readonly question: RawQuestion; readonly name: string }
	| { readonly kind: "parent"; readonly question: RawQuestion; readonly name: string }
	| { readonly kind: "variable"; readonly variable: LibraryVariable; readonly name: string };

/** A parent in the form, with the variable it is a copy of when the library lists that variable. */
type Parent = { readonly question: RawQuestion; readonly variable: LibraryVariable | null };
type LinkedParent = { readonly question: RawQuestion; readonly variable: LibraryVariable };

const isLinked = (parent: Parent): parent is LinkedParent => parent.variable !== null;

/**
 * A question's parents, each once, in the order its rule names them. Null when the rule names a question this
 * form does not have, which the form's own checks report: nothing is planned until that is fixed.
 */
function parentsIn(
	question: RawQuestion,
	questions: ReadonlyMap<string, RawQuestion>,
	variables: ReadonlyMap<string, LibraryVariable>
): Parent[] | null {
	const parents: Parent[] = [];
	for (const id of new Set(references(question))) {
		const parent = questions.get(id);
		if (!parent) return null;
		const tag = parent.librarySource?.variableId.toLowerCase();
		parents.push({ question: parent, variable: (tag && variables.get(tag)) || null });
	}
	return parents;
}

/** The highest level that suits every linked parent: their site when one is a Site variable, else Project. */
function offerFor(variables: readonly LibraryVariable[]): Destination | null {
	const sites = new Set(variables.filter(variable => variable.level === "site").map(variable => variable.site_id));
	if (sites.size > 1) return null;
	const [site] = sites;
	if (site !== undefined) return site ? { level: "site", siteId: site } : null;
	return variables.some(variable => variable.level === "project") ? { level: "project" } : null;
}

function linkedMap(parents: readonly Parent[]): Linked {
	return new Map(parents.filter(isLinked).map(({ question, variable }) => [question.id, variable.id.toLowerCase()]));
}

type Member = { readonly column: string; readonly holder: ColumnHolder };
type Clash = { readonly column: string; readonly holders: readonly ColumnHolder[] };

/**
 * The first data column two members share, with everyone who holds it, or null. The API compares data columns
 * exactly, so "Age" and "age" do not clash.
 */
function clashIn(members: readonly Member[]): Clash | null {
	for (const { column } of members) {
		const holders = members.filter(member => member.column === column).map(member => member.holder);
		if (holders.length > 1) return { column, holders };
	}
	return null;
}

function clashReason({ column, holders }: Clash): string {
	const names = holders.map(holder => holder.name);
	// Only the question's own name is a phrase of ours; a label or code keeps the case it was given.
	if (holders[0].kind === "question") names[0] = "This question";
	return `${listWords(names)} would share the data column ${column}. A variable and the variables it needs must each have their own data column.`;
}

/**
 * What saving `questionId` to `destination` would take. A parent tagged with a variable the read no longer lists
 * counts as not saved, as its source line says "no longer in the library". Null when the form has no such
 * question, or its rule names a question the form does not have or loops back to the question itself: the form's
 * own checks report both, and nothing is planned until they are fixed.
 */
export function planSave(
	raw: RawDefinition,
	questionId: string,
	library: Library | null,
	destination: Destination
): SavePlan | null {
	const questions = new Map(raw.questions.map(question => [question.id, question]));
	const question = questions.get(questionId);
	if (!question) return null;
	const variables = new Map(library?.variables.map(({ variable }) => [variable.id.toLowerCase(), variable]));
	const parents = parentsIn(question, questions, variables);
	if (!parents) return null;
	const unsaved = parents.filter(parent => !parent.variable);
	// Only the one unsaved parent travels with the question, so only its own parents matter here.
	const single = unsaved.length === 1 ? unsaved[0].question : null;
	const grand = single ? parentsIn(single, questions, variables) : [];
	if (!grand) return null;
	if ([...parents, ...grand].some(parent => parent.question.id === question.id)) return null;
	if (!library && [...parents, ...grand].some(parent => parent.question.librarySource))
		return { kind: "unchecked", question, destination };

	const travels = single !== null && grand.every(isLinked);
	const linked = [...parents, ...(travels ? grand : [])].filter(isLinked);
	const lower = linked.find(parent => !parentAllowed(destination, parent.variable));
	if (lower) {
		const offer = offerFor(linked.map(parent => parent.variable));
		// Name the parent that sets the level offered, so the sentence and the offer agree.
		const named =
			linked.find(
				({ variable }) =>
					offer !== null &&
					variable.level === offer.level &&
					(offer.level !== "site" || variable.site_id === offer.siteId)
			) ?? lower;
		return { kind: "lower", question, destination, parent: named.question, variable: named.variable, offer };
	}

	// The data columns one request would bring together: the question's (its ID), the travelling parent's, and
	// every library variable the sent rules need. Without its rule the question keeps only its answer list.
	const entries = library?.variables ?? [];
	const sites = library?.sites ?? [];
	const variableName = (variable: LibraryVariable) =>
		entries.some(({ variable: other }) => other.id !== variable.id && other.code === variable.code)
			? `${variable.code} (${levelLabel(variable, sites)})`
			: variable.code;
	const members = (parent: RawQuestion | null, needs: readonly LinkedParent[]): Member[] => [
		{ column: question.id, holder: { kind: "question", question, name: "this question" } },
		...(parent
			? [{ column: parent.id, holder: { kind: "parent" as const, question: parent, name: parent.label } }]
			: []),
		...requiredVariables(
			needs.map(({ variable }) => variable.id),
			entries
		).map(variable => ({
			column: variable.settings.exportColumn,
			holder: { kind: "variable" as const, variable, name: variableName(variable) }
		}))
	];
	const follows = question.dynamicFrom?.question;
	const followsUnsaved = unsaved.some(parent => parent.question.id === follows);
	const answerList = linked.filter(parent => parent.question.id === follows);
	const ruleless = clashIn(members(null, answerList));
	const column = (clash: Clash, withoutRule: boolean): SavePlan => ({
		kind: "column",
		question,
		destination,
		linked: linkedMap(parents),
		column: clash.column,
		holders: clash.holders,
		reason: clashReason(clash),
		withoutRule
	});

	if (unsaved.length === 0) {
		const clash = clashIn(members(null, linked));
		if (clash) return column(clash, ruleless === null);
		return { kind: "plain", question, destination, linked: linkedMap(parents) };
	}
	if (travels) {
		const required = follows === single.id;
		const clash = clashIn(members(single, linked));
		// Unticking the parent drops the rule, which clears the clash unless the answer list causes it.
		if (clash) return column(clash, !required && ruleless === null);
		return {
			kind: "parent",
			question,
			destination,
			linked: linkedMap([...parents, ...grand]),
			parent: single,
			required
		};
	}
	// Saving `first` first cannot clear a clash the answer list alone causes, so that clash is the one to name.
	if (!followsUnsaved && ruleless) return column(ruleless, false);
	return {
		kind: "first",
		question,
		destination,
		linked: linkedMap(parents),
		first: unsaved[0].question,
		withoutRule: !followsUnsaved
	};
}

/** What the dialog asked: the codes, the group, and whether the display rule (and so the parent) is kept. */
export type SaveForm = {
	readonly code: string;
	readonly parentCode: string;
	readonly group: string;
	readonly withRule: boolean;
};

/**
 * The rows of the one create request, the parent first, or null when this plan cannot be sent as answered:
 * a lower parent, an unread library, or a "first" or "column" plan whose rule was not given up (or cannot be).
 * Without its rule only the library's variable loses `dependsOn`; the form's question keeps it.
 */
export function buildItems(plan: SavePlan, form: SaveForm): VariableCreate[] | null {
	if (plan.kind === "lower" || plan.kind === "unchecked") return null;
	if ((plan.kind === "first" || plan.kind === "column") && (form.withRule || !plan.withoutRule)) return null;
	const withParent = plan.kind === "parent" && (form.withRule || plan.required);
	const keepsRule = plan.kind === "plain" || withParent;
	const identities = new Map(plan.linked);
	if (withParent) identities.set(plan.parent.id, `new:${PARENT_KEY}`);
	// planSave names every parent the sent rules keep, so a form ID never reaches the API from here.
	const reference = (formRef: string) => identities.get(formRef) ?? formRef;
	const { destination } = plan;
	const group = form.group.trim();
	const item = (key: string, question: RawQuestion, code: string): VariableCreate => ({
		client_key: key,
		level: destination.level,
		...(destination.level === "site" ? { site_id: destination.siteId } : {}),
		code,
		group,
		section: question.act,
		settings: toLibrarySettings(question, { exportColumn: question.id, reference })
	});
	// The message shown when the rule opens the question is part of the rule, as the editor treats it: both go.
	const { dependsOn, openedBy, ...ruleless } = plan.question;
	void dependsOn;
	void openedBy;
	const question = item(QUESTION_KEY, keepsRule ? plan.question : ruleless, form.code);
	return withParent ? [item(PARENT_KEY, plan.parent, form.parentCode), question] : [question];
}

/** A created row as the create response returns it; only what a source tag needs. */
export type CreatedRow = {
	readonly client_key: string;
	readonly variable: {
		readonly id: string;
		readonly level: LibrarySource["level"];
		readonly code: string;
		readonly revision: number;
	};
};

/**
 * The source tags for the questions just saved, matched to the response's rows by their request names only:
 * never by position, which the API does not promise to keep, nor by code, which another level may share.
 */
export function tagsFromCreated(
	created: readonly CreatedRow[],
	plan: SavePlan,
	copiedAt = new Date().toISOString()
): { readonly questionId: string; readonly source: LibrarySource }[] {
	const questionIds = new Map([[QUESTION_KEY, plan.question.id]]);
	if (plan.kind === "parent") questionIds.set(PARENT_KEY, plan.parent.id);
	return created.flatMap(({ client_key, variable }) => {
		const questionId = questionIds.get(client_key);
		if (questionId === undefined) return [];
		const source: LibrarySource = {
			variableId: variable.id.toLowerCase(),
			level: variable.level,
			code: variable.code,
			copiedRevision: variable.revision,
			copiedAt,
			edited: false
		};
		return [{ questionId, source }];
	});
}

/**
 * A create whose reply was lost: what it sent, and the library read on screen when the check began. Its
 * variables may be in the library, and only the person may link them, so the draft editor keeps it until they do
 * or a later save goes through, whichever question is on screen meanwhile. A later save whose reply is lost as well
 * takes its place: one save is checked at a time.
 */
export type LostSave = {
	readonly items: readonly VariableCreate[];
	readonly plan: SavePlan;
	readonly since: LibraryLoad;
	/** Sent questions whose ID changed since, to the ID each has now: null once it was removed from the form. */
	readonly ids: ReadonlyMap<string, string | null>;
};

/** Lost saves by the ID their question has now. */
export type LostSaves = ReadonlyMap<string, LostSave>;

/** `saves` with this question's lost save replaced, or dropped when it is settled or the question is gone. */
export function withLostSave(saves: LostSaves, questionId: string, lost: LostSave | null): LostSaves {
	if (lost === null && !saves.has(questionId)) return saves;
	const next = new Map(saves);
	if (lost) next.set(questionId, lost);
	else next.delete(questionId);
	return next;
}

/** The ID a sent question has now, or null when the form no longer has it. */
export function idNow(ids: LostSave["ids"], sentId: string): string | null {
	const now = ids.get(sentId);
	return now === undefined ? sentId : now;
}

function follow(lost: LostSave, from: string, to: string | null): LostSave {
	const sent = [lost.plan.question.id, ...(lost.plan.kind === "parent" ? [lost.plan.parent.id] : [])];
	const ids = new Map(lost.ids);
	for (const sentId of sent) if (idNow(lost.ids, sentId) === from) ids.set(sentId, to);
	return { ...lost, ids };
}

/** Lost saves after a question's ID changed: a lost save follows its question, and its parent's new ID too. */
export function renameInLostSaves(saves: LostSaves, from: string, to: string): LostSaves {
	if (saves.size === 0 || from === to) return saves;
	return new Map([...saves].map(([id, lost]) => [id === from ? to : id, follow(lost, from, to)]));
}

/**
 * Lost saves after a question was removed: its own goes with it, and one it was saved with as a parent no longer
 * names it, so a later question given the same ID is not taken for it.
 */
export function removeFromLostSaves(saves: LostSaves, id: string): LostSaves {
	if (saves.size === 0) return saves;
	return new Map([...withLostSave(saves, id, null)].map(([key, lost]) => [key, follow(lost, id, null)]));
}
