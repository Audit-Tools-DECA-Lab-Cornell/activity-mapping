import { isZoneForm, questionNumber, SHARED_ACTS, ZONE_ACTS } from "../forms/model";
import { ACT_ORDER, type RawDefinition, type RawQuestion } from "../forms/raw";
import { levelLabel, libraryGroups } from "./model";
import {
	conditionParents,
	type DraftContext,
	parentsOf,
	type Pick,
	pickVariable,
	pickVariables,
	type Refusal,
	type Selection
} from "./pick";
import type { LibraryEntry, LibrarySite, LibraryVariable } from "./schema";

/**
 * The "Add from library" panel's rules (LIBRARY-UI.md 5.1), pure so the unit tests load them directly. Every
 * decision comes from the picker in pick.ts: each row is checked alone against the draft, and the ticked rows
 * together as one selection, so a parent two ticked rows share is copied and counted once. The panel words
 * the outcome, and spots before a tick the one clash a single row cannot see: two ticked rows, or the
 * parents they bring, on one data column.
 */

type Problem = (question: RawQuestion) => string | null;
type Variables = ReadonlyMap<string, LibraryVariable>;

/**
 * What the sentences need besides the draft and the library: which questions in this form the editor offers to
 * remove (`isRemovable`), so a sentence says "Remove Age1 first" only where Question settings show Remove, and
 * the project's sites, which name a site variable's level.
 */
export type Wording = {
	readonly removable: (question: RawQuestion) => boolean;
	readonly sites: readonly LibrarySite[];
	/** What the copies join: a form's draft (5.1), or a form template's list (6.2). A form when not given. */
	readonly target?: "form" | "template";
};

/** "this form", or "this template": what a sentence says the copies join. */
function where(wording: Wording): string {
	return wording.target === "template" ? "this template" : "this form";
}

/** Without the editor's word no question counts as removable, so no sentence offers a Remove that is not there. */
const PLAIN: Wording = { removable: () => false, sites: [] };

/** What a parent is needed for: the variable's display rule, its answer options, or both. */
export type Because = "rule" | "options" | "both";

/**
 * A parent a tick also adds, and what needs it: the row's display rule or answer options when they name it,
 * or else `by`, the other added parents whose rules name it.
 */
export type Also = { readonly name: string; readonly because: Because | null; readonly by: readonly string[] };

export type RowState =
	| {
			readonly kind: "available";
			/** The parents a tick also adds: not in the form and not ticked themselves. */
			readonly also: readonly Also[];
	  }
	/** The copy in this form, found by its source tag, so a renamed copy still counts. */
	| { readonly kind: "in-form"; readonly question: RawQuestion; readonly number: string }
	| { readonly kind: "blocked"; readonly reason: string };

/** "A", "A and B", "A, B and C"; "A, B or C" with "or". */
export function listWords(words: readonly string[], joiner: "and" | "or" = "and"): string {
	if (words.length <= 1) return words[0] ?? "";
	return `${words.slice(0, -1).join(", ")} ${joiner} ${words[words.length - 1]}`;
}

function variableOf(question: RawQuestion): string | undefined {
	return question.librarySource?.variableId;
}

/** Every data column a question holds: its ID, its column and its option sets' columns. */
function columnsOf(question: RawQuestion): string[] {
	return [
		question.id,
		question.exportColumn,
		...Object.values(question.dynamicFrom?.sets ?? {}).map(set => set.exportColumn)
	].filter((column): column is string => typeof column === "string" && column !== "");
}

/** The name a sentence gives a draft question: its code, or its ID when it has none. */
function nameOf(question: RawQuestion | undefined): string {
	return question?.code || question?.id || "another question";
}

/**
 * The name a sentence gives a library variable: its code, with its level when another variable in the library
 * has the same code, as the rows themselves are told apart ("Age1 (Universal)", "Age1 (Project)").
 */
function variableName(variable: LibraryVariable, byId: Variables, wording: Wording): string {
	for (const other of byId.values())
		if (other.id !== variable.id && other.code === variable.code)
			return `${variable.code} (${levelLabel(variable, wording.sites)})`;
	return variable.code;
}

/** A question the selection would add, named by the variable it copies. */
function copyName(question: RawQuestion, byId: Variables, wording: Wording): string {
	const variable = byId.get(variableOf(question) ?? "");
	return variable ? variableName(variable, byId, wording) : nameOf(question);
}

/** What a variable needs a parent for: its display rule, its answer options, or both; null when it names neither. */
export function becauseOf(variable: LibraryVariable, parent: string): Because | null {
	const { dependsOn, dynamicFrom } = variable.settings;
	const rule = dependsOn ? conditionParents(dependsOn).includes(parent) : false;
	const options = dynamicFrom?.question === parent;
	if (rule && options) return "both";
	if (rule) return "rule";
	if (options) return "options";
	return null;
}

const BECAUSE: Record<Because, string> = {
	rule: "needed for its display rule",
	options: "needed for its answer options",
	both: "needed for its display rule and answer options"
};

/**
 * "Also adds FixedNat1, needed for its display rule" under a row that brings a parent. Parents needed for
 * different things each say what: "Also adds Climb1, needed for its display rule, and PlayType1, needed by Climb1".
 */
export function alsoText(state: Extract<RowState, { kind: "available" }>): string | null {
	const groups: { names: string[]; why: string | null }[] = [];
	for (const parent of state.also) {
		const why = parent.because
			? BECAUSE[parent.because]
			: parent.by.length > 0
				? `needed by ${listWords(parent.by)}`
				: null;
		const group = groups.find(candidate => candidate.why === why);
		if (group) group.names.push(parent.name);
		else groups.push({ names: [parent.name], why });
	}
	if (groups.length === 0) return null;
	const clauses = groups.map(group => `${listWords(group.names)}${group.why ? `, ${group.why}` : ""}`);
	const last = clauses[clauses.length - 1];
	return `Also adds ${clauses.length === 1 ? last : `${clauses.slice(0, -1).join(", ")}, and ${last}`}`;
}

/**
 * The parents a tick adds besides the row and the ticked rows, each with what needs it. Those the row's own
 * rule or options name come first, so the sentence reads from the row outwards.
 */
function alsoOf(
	row: LibraryVariable,
	adds: readonly RawQuestion[],
	tickedIds: ReadonlySet<string>,
	byId: Variables,
	wording: Wording
): Also[] {
	const also = adds
		.filter(question => {
			const id = variableOf(question);
			return id !== row.id && !tickedIds.has(id ?? "");
		})
		.map(question => {
			const id = variableOf(question) ?? "";
			const because = becauseOf(row, id);
			const by = because
				? []
				: adds
						.filter(other => {
							const variable = byId.get(variableOf(other) ?? "");
							return other !== question && variable !== undefined && parentsOf(variable).includes(id);
						})
						.map(other => copyName(other, byId, wording));
			return { name: copyName(question, byId, wording), because, by };
		});
	return [...also.filter(parent => parent.because), ...also.filter(parent => !parent.because)];
}

/** Each variable checked alone against the draft, as one tick would add it. */
export function alonePicks(
	draft: DraftContext,
	variables: readonly LibraryVariable[],
	byId: Variables,
	problemOf: Problem
): Map<string, Pick> {
	return new Map(variables.map(variable => [variable.id, pickVariable(draft, variable, byId, problemOf)]));
}

/** Every ancestor a variable's rules name, nearest first, each once. */
export function ancestorsOf(variable: LibraryVariable, byId: Variables): string[] {
	const found: string[] = [];
	const visit = (id: string) => {
		for (const parent of parentsOf(byId.get(id) ?? variable)) {
			if (parent === variable.id || found.includes(parent)) continue;
			found.push(parent);
			if (byId.has(parent)) visit(parent);
		}
	};
	visit(variable.id);
	return found;
}

/** The answer's label as the library holds the parent, since this form's copy may no longer have it. */
function answerLabel(parent: RawQuestion | undefined, code: string, byId: Variables): string {
	const variable = byId.get(variableOf(parent ?? ({} as RawQuestion)) ?? "");
	const options = [
		...(variable?.settings.options ?? []),
		...Object.values(variable?.settings.dynamicFrom?.sets ?? {}).flatMap(set => set.options),
		...(parent?.options ?? [])
	];
	return options.find(option => option.code === code)?.label ?? code;
}

/** A variable in what the other ticked rows add: `ticked` when it is ticked itself, `by` the ticked rows that need it. */
type InSelection = { readonly name: string; readonly ticked: boolean; readonly by: readonly string[] };

/** How a variable a refusal names stands to the row being ticked: the row, its parent, or part of the selection. */
type Relation =
	| { readonly kind: "row"; readonly name: string }
	| { readonly kind: "parent"; readonly name: string }
	/** Unticking every one of `untick` takes it out of the selection. */
	| ({ readonly kind: "selection"; readonly untick: readonly string[] } & InSelection)
	| { readonly kind: "unknown"; readonly name: string | null };

function relationOf(
	id: string | undefined,
	row: LibraryVariable,
	ticked: readonly LibraryVariable[],
	byId: Variables,
	wording: Wording
): Relation {
	const name = (variable: LibraryVariable) => variableName(variable, byId, wording);
	if (id === undefined || id === row.id) return { kind: "row", name: name(row) };
	const variable = byId.get(id) ?? ticked.find(candidate => candidate.id === id);
	if (!variable) return { kind: "unknown", name: null };
	if (ancestorsOf(row, byId).includes(id)) return { kind: "parent", name: name(variable) };
	// Every other ticked row that is the variable or brings it, so unticking them all frees the row.
	const holders = ticked.filter(
		candidate => candidate.id !== row.id && (candidate.id === id || ancestorsOf(candidate, byId).includes(id))
	);
	if (holders.length === 0) return { kind: "unknown", name: name(variable) };
	const by = holders.filter(candidate => candidate.id !== id);
	return {
		kind: "selection",
		name: name(variable),
		ticked: by.length < holders.length,
		by: by.map(name),
		untick: holders.map(name)
	};
}

/** "PlayType1, which Climb1 adds": a variable the other ticked rows bring, by where it comes from. */
function selectionName({ name, ticked, by }: InSelection): string {
	const verb = (one: string, many: string) => (by.length > 1 ? many : one);
	if (ticked && by.length > 0) return `${name}, which you ticked and ${listWords(by)} ${verb("needs", "need")}`;
	if (ticked) return `${name}, which you ticked`;
	return `${name}, which ${listWords(by)} ${verb("adds", "add")}`;
}

/** A variable other than the row or its parent, by its place in the selection. */
function subjectName(relation: Exclude<Relation, { kind: "row" | "parent" }>): string {
	if (relation.kind === "selection") return `${selectionName(relation)},`;
	return relation.name ?? "A variable it needs";
}

/** The start of a clash sentence: who holds the column or role that is wanted twice. */
function holderPhrase(relation: Relation, verb: "uses" | "records"): string {
	const own = verb === "uses" ? "Uses" : "Records";
	switch (relation.kind) {
		case "row":
			return own;
		case "parent":
			return `Needs ${relation.name}, which ${verb}`;
		default:
			return `${subjectName(relation)} ${verb}`;
	}
}

/**
 * The question already holding the column or role, and what to do about it. A question in this form is removed
 * where the editor offers that; otherwise its Question ID, which is its data column, is changed. One the other
 * ticked rows would add is unticked, every row that brings it named. When the row and its own parents clash, the
 * library variable needs correcting. `which` says the name ends in a which-clause, so a sentence can close it.
 */
function ownerPhrase(
	refusal: Refusal,
	row: LibraryVariable,
	raw: RawDefinition,
	ticked: readonly LibraryVariable[],
	byId: Variables,
	wording: Wording
): { readonly name: string; readonly which: boolean; readonly remedy: string } {
	const question = raw.questions.find(candidate => candidate.id === refusal.owner);
	if (question) {
		const name = nameOf(question);
		const remedy = wording.removable(question)
			? `Remove ${name} first.`
			: refusal.kind === "data-column"
				? `Change the Question ID of ${name} first.`
				: "";
		return { name: `${name} in ${where(wording)}`, which: false, remedy };
	}
	const owner: Relation =
		refusal.ownerVariable === undefined
			? { kind: "unknown", name: null }
			: relationOf(refusal.ownerVariable, row, ticked, byId, wording);
	if (owner.kind === "selection")
		return { name: selectionName(owner), which: true, remedy: `Untick ${listWords(owner.untick)} first.` };
	if (owner.kind === "unknown") {
		const name = owner.name ?? "another question";
		return ticked.some(variable => variable.id !== row.id)
			? { name: `${name}, which the ticked variables add`, which: true, remedy: "Untick one of them first." }
			: { name, which: false, remedy: "" };
	}
	// The row itself or one of its parents holds it: the other side is a ticked row, or the library's own rules.
	const subject = relationOf(refusal.subject, row, ticked, byId, wording);
	const remedy =
		subject.kind === "selection"
			? `Untick ${listWords(subject.untick)} first.`
			: "Correct the library variable before adding it.";
	return owner.kind === "parent"
		? { name: `${owner.name}, which it needs`, which: true, remedy }
		: { name: owner.name, which: false, remedy };
}

/** The sections whose questions make a form about play: every section but the zone sections and Record. */
const PLAY_SECTIONS = ACT_ORDER.filter(act => !ZONE_ACTS.has(act) && !SHARED_ACTS.has(act));

/**
 * The round refusal when ticked rows hold it up, naming them and what to do here: in a form that asks about
 * nothing else yet, a zone row is ticked with no row about play beside it; in a zone form, a row about play
 * is ticked. Null when no ticked row is part of it, so the picker's words stand.
 */
function roundSentence(
	row: LibraryVariable,
	raw: RawDefinition,
	ticked: readonly LibraryVariable[],
	byId: Variables,
	wording: Wording
): string | null {
	const zone = isZoneForm(raw);
	const turns = (variable: LibraryVariable | undefined) => {
		if (!variable) return false;
		return zone
			? !ZONE_ACTS.has(variable.section) && !SHARED_ACTS.has(variable.section)
			: ZONE_ACTS.has(variable.section);
	};
	const stuck = ticked.filter(
		variable => turns(variable) || ancestorsOf(variable, byId).some(id => turns(byId.get(id)))
	);
	if (stuck.length === 0) return null;
	const names = listWords(stuck.map(variable => variableName(variable, byId, wording)));
	if (zone)
		return `This form asks only about a zone, so map packages use it for the Inventory round. ${names} would make it a form about play events. Untick ${names} first.`;
	const one = stuck.length === 1;
	return `${one && stuck[0].id === row.id ? "It" : names} ${one ? "needs" : "need"} a variable from the ${listWords(PLAY_SECTIONS, "or")} section beside ${one ? "it" : "them"}, or this form would ask only about a zone. Tick one, or untick ${names}.`;
}

/**
 * A refusal in the design's words (LIBRARY-UI.md 5.1); anything the design does not word keeps the picker's.
 * `ticked` are the rows ticked with this one (the row itself among them when it is ticked), so a clash with a
 * question they would add names them, as "two variables that share a data column block the second, naming
 * the first" asks.
 */
export function refusalSentence(
	refusal: Refusal,
	row: LibraryVariable,
	raw: RawDefinition,
	byId: Variables,
	ticked: readonly LibraryVariable[] = [],
	wording: Wording = PLAIN
): string {
	const subject = relationOf(refusal.subject, row, ticked, byId, wording);
	if (refusal.kind === "data-column" && refusal.owner !== undefined) {
		const owner = ownerPhrase(refusal, row, raw, ticked, byId, wording);
		return `${holderPhrase(subject, "uses")} the same data column as ${owner.name}.${owner.remedy ? ` ${owner.remedy}` : ""}`;
	}
	if (refusal.kind === "observer" && refusal.owner !== undefined) {
		// The picker's sentence names the form's question by number; it fits only the row against the form.
		const inForm = raw.questions.some(question => question.id === refusal.owner);
		if (inForm && subject.kind === "row" && wording.target !== "template") return refusal.reason;
		const owner = ownerPhrase(refusal, row, raw, ticked, byId, wording);
		return `${holderPhrase(subject, "records")} who observed, as ${owner.name}${owner.which ? "," : ""} does. A form has one question for that.${owner.remedy ? ` ${owner.remedy}` : ""}`;
	}
	if (refusal.kind === "parent-changed" && refusal.parent !== undefined) {
		const parent = raw.questions.find(question => question.id === refusal.parent);
		// A parent this selection would add is the library's own, not a copy this form changed.
		if (!parent) return refusal.reason;
		const label = parent.label.trim() || nameOf(parent);
		const [own, theirs] = refusal.options
			? ["Its answer options need", "has answer options that need"]
			: ["Its display rule needs", "has a display rule that needs"];
		const needs =
			subject.kind === "row"
				? own
				: `${subject.kind === "parent" ? `${subject.name}, which it needs,` : subjectName(subject)} ${theirs}`;
		const library = byId.get(variableOf(parent) ?? "");
		// Question settings keep a copy's answer format, and an answer added there gets a code of its own, so the
		// copy cannot be put back by hand. A copy the editor can remove makes way for the library's again.
		const remedy =
			library && wording.removable(parent)
				? " Remove that question first. This variable then adds it again from the library."
				: "";
		const codes = [
			...(parent.options ?? []),
			...Object.values(parent.dynamicFrom?.sets ?? {}).flatMap(set => set.options)
		].map(option => option.code);
		const choice = parent.kind === "one" || parent.kind === "many";
		if (
			refusal.answer !== undefined &&
			choice &&
			(library === undefined || library.settings.kind === parent.kind) &&
			!codes.includes(refusal.answer)
		)
			return `${needs} the answer “${answerLabel(parent, refusal.answer, byId)}” on ${label}, which this form's copy no longer has.${remedy}`;
		return `${needs} ${label} to keep the answer format it has in the library. This form's copy has a different one.${remedy}`;
	}
	if (refusal.kind === "round") return roundSentence(row, raw, ticked, byId, wording) ?? refusal.reason;
	if (refusal.kind === "missing-parent" && wording.target === "template")
		return "A variable it needs is not in this organization's library. A template lists Universal and Organization variables only.";
	return refusal.reason;
}

/** The questions a row brings: itself and the parents it adds that are not in the form. */
type Brings = { readonly questions: readonly RawQuestion[] };
/** A ticked row and what it brings. */
type Ticked = { readonly variable: LibraryVariable; readonly pick: Brings };

/**
 * Why a row cannot join the ticked rows, before it is ticked: it, or a parent it brings, uses a data column
 * (or records who observed, as only one question may) that a ticked row or one of its parents also brings.
 * A parent both bring is shared, not a clash. The remedy names every ticked row that is or brings the
 * question in the way, so unticking them frees the row. Null when nothing clashes.
 */
export function clashWithTicked(
	row: LibraryVariable,
	alone: Brings,
	ticked: readonly Ticked[],
	byId: Variables = new Map(),
	wording: Wording = PLAIN
): string | null {
	const mine = new Set(alone.questions.map(variableOf));
	const name = (variable: LibraryVariable) => variableName(variable, byId, wording);
	for (const other of ticked) {
		if (other.variable.id === row.id) continue;
		const theirs = new Set(other.pick.questions.map(variableOf));
		for (const question of alone.questions) {
			if (theirs.has(variableOf(question))) continue;
			const parent = variableOf(question) === row.id ? null : copyName(question, byId, wording);
			for (const held of other.pick.questions) {
				if (mine.has(variableOf(held))) continue;
				const column = columnsOf(question).some(candidate => columnsOf(held).includes(candidate));
				if (!column && !(question.role === "observer" && held.role === "observer")) continue;
				const id = variableOf(held);
				const holders = ticked
					.filter(
						candidate =>
							candidate.variable.id !== row.id &&
							(candidate.variable.id === id ||
								candidate.pick.questions.some(brought => variableOf(brought) === id))
					)
					.map(candidate => candidate.variable);
				const by = holders.filter(variable => variable.id !== id).map(name);
				const what = selectionName({
					name: copyName(held, byId, wording),
					ticked: by.length < holders.length,
					by
				});
				const untick = `Untick ${listWords(holders.map(name))} first.`;
				if (column)
					return `${parent ? `Needs ${parent}, which uses` : "Uses"} the same data column as ${what}. ${untick}`;
				return `${parent ? `Needs ${parent}, which records` : "Records"} who observed, as ${what}, does. A form has one question for that. ${untick}`;
			}
		}
	}
	return null;
}

/**
 * Each row's state against the draft and the ticked rows. A row refused alone only because the form would
 * change round (a zone question joining a form that asks about nothing else yet) is offered when the ticked
 * rows and it pass together.
 */
export function rowStates(
	draft: DraftContext,
	entries: readonly LibraryEntry[],
	alone: ReadonlyMap<string, Pick>,
	tickedIds: ReadonlySet<string>,
	byId: Variables,
	problemOf: Problem,
	wording: Wording = PLAIN
): Map<string, RowState> {
	const tickedVariables = [...tickedIds].flatMap(id => byId.get(id) ?? []);
	// A ticked row offered only beside the others (the round case below) brings what it brings within them.
	let together: Selection | null = null;
	const ticked: Ticked[] = [];
	for (const variable of tickedVariables) {
		const pick = alone.get(variable.id);
		if (pick?.ok) {
			ticked.push({ variable, pick });
			continue;
		}
		if (pick?.kind !== "round") continue;
		together ??= pickVariables(draft, tickedVariables, byId, problemOf);
		if (!together.ok) continue;
		const own = new Set([variable.id, ...ancestorsOf(variable, byId)]);
		ticked.push({
			variable,
			pick: { questions: together.questions.filter(question => own.has(variableOf(question) ?? "")) }
		});
	}
	const inForm = new Map<string, RawQuestion>();
	for (const question of draft.raw.questions) {
		const id = variableOf(question);
		if (id && !inForm.has(id)) inForm.set(id, question);
	}
	const states = new Map<string, RowState>();
	for (const { variable } of entries) {
		const pick = alone.get(variable.id);
		const available = (adds: readonly RawQuestion[]): RowState => ({
			kind: "available",
			also: alsoOf(variable, adds, tickedIds, byId, wording)
		});
		if (!pick) {
			states.set(variable.id, {
				kind: "blocked",
				reason: "This variable could not be checked. Close the library and open it again."
			});
			continue;
		}
		if (!pick.ok && pick.kind === "in-form") {
			const question = inForm.get(variable.id);
			if (question) {
				const index = draft.raw.questions.indexOf(question);
				states.set(variable.id, { kind: "in-form", question, number: questionNumber(index) });
				continue;
			}
		}
		if (!pick.ok) {
			const others = tickedVariables.filter(other => other.id !== variable.id);
			if (pick.kind === "round" && others.length > 0) {
				const joined = pickVariables(draft, [...others, variable], byId, problemOf);
				if (joined.ok) {
					const own = new Set([variable.id, ...ancestorsOf(variable, byId)]);
					states.set(
						variable.id,
						available(joined.questions.filter(question => own.has(variableOf(question) ?? "")))
					);
					continue;
				}
				// Beside the ticked rows the round is fine; what stops it now is what they clash on.
				if (joined.kind !== "round") {
					states.set(variable.id, {
						kind: "blocked",
						reason: refusalSentence(joined, variable, draft.raw, byId, others, wording)
					});
					continue;
				}
			}
			// A ticked row stuck alone (its companion unticked) is named among the ticked rows, so the sentence can
			// say to untick it.
			const among = tickedIds.has(variable.id) ? tickedVariables : [];
			states.set(variable.id, {
				kind: "blocked",
				reason: refusalSentence(pick, variable, draft.raw, byId, among, wording)
			});
			continue;
		}
		const clash = tickedIds.has(variable.id) ? null : clashWithTicked(variable, pick, ticked, byId, wording);
		states.set(variable.id, clash ? { kind: "blocked", reason: clash } : available(pick.questions));
	}
	return states;
}

/** The ticked rows in the library's order, as the picker takes them. */
export function tickedVariables(entries: readonly LibraryEntry[], tickedIds: ReadonlySet<string>): LibraryVariable[] {
	return entries.filter(entry => tickedIds.has(entry.variable.id)).map(entry => entry.variable);
}

/** The whole selection through the picker: what Add would insert, shared parents once, or why it cannot. */
export function selectionOf(
	draft: DraftContext,
	ticked: readonly LibraryVariable[],
	byId: Variables,
	problemOf: Problem,
	copiedAt?: string
): Selection | null {
	if (ticked.length === 0) return null;
	return pickVariables(draft, ticked, byId, problemOf, copiedAt);
}

/** Whether ticking a row keeps the selection addable; the reason in the design's words when it does not. */
export function tickRefusal(
	draft: DraftContext,
	ticked: readonly LibraryVariable[],
	row: LibraryVariable,
	byId: Variables,
	problemOf: Problem,
	wording: Wording = PLAIN
): string | null {
	const others = ticked.filter(other => other.id !== row.id);
	const together = pickVariables(draft, [...others, row], byId, problemOf);
	return together.ok ? null : refusalSentence(together, row, draft.raw, byId, others, wording);
}

/**
 * Why the ticked rows cannot be added together, for the footer, where no row stands beside the sentence: it
 * names the ticked row that is stuck, the one refused or the one that brings the refused parent. The rows'
 * own checks stop this at the tick, so it shows only after the draft changed while the panel was open.
 */
export function selectionProblem(
	refusal: Refusal,
	ticked: readonly LibraryVariable[],
	raw: RawDefinition,
	byId: Variables,
	wording: Wording = PLAIN
): string {
	const subject = refusal.subject;
	const row =
		ticked.find(variable => variable.id === subject) ??
		(subject === undefined ? undefined : ticked.find(variable => ancestorsOf(variable, byId).includes(subject)));
	if (!row) return refusal.reason;
	return `${variableName(row, byId, wording)} cannot be added now. ${refusalSentence(refusal, row, raw, byId, ticked, wording)}`;
}

/** The footer's note: each parent the selection adds without its own tick, and which ticked rows need it. */
export function footerNotes(
	selection: Extract<Selection, { ok: true }>,
	ticked: readonly LibraryVariable[],
	byId: Variables,
	wording: Wording = PLAIN
): string[] {
	const tickedIds = new Set(ticked.map(variable => variable.id));
	const needs = new Map(ticked.map(variable => [variable.id, new Set(ancestorsOf(variable, byId))]));
	return selection.questions
		.filter(question => !tickedIds.has(variableOf(question) ?? ""))
		.map(question => {
			const id = variableOf(question) ?? "";
			const by = ticked
				.filter(variable => needs.get(variable.id)?.has(id))
				.map(variable => variableName(variable, byId, wording));
			const name = copyName(question, byId, wording);
			return by.length > 0 ? `Also adds ${name}, needed by ${listWords(by)}.` : `Also adds ${name}.`;
		});
}

/** "Add 3 questions": every question the selection inserts, parents included; "Add 3 variables" to a template. */
export function addLabel(count: number, target: "form" | "template" = "form"): string {
	const noun = target === "template" ? "variable" : "question";
	if (count === 0) return `Add ${noun}s`;
	return count === 1 ? `Add 1 ${noun}` : `Add ${count} ${noun}s`;
}

export type PanelGroup = { readonly name: string; readonly slug: string; readonly entries: readonly LibraryEntry[] };

/** The shown rows under their group headings, groups by name, rows in the library's order. */
export function groupedEntries(entries: readonly LibraryEntry[]): PanelGroup[] {
	return libraryGroups(entries)
		.map(group => ({
			name: group.name,
			slug: group.slug,
			entries: entries.filter(entry => entry.variable.group === group.name)
		}))
		.filter(group => group.entries.length > 0);
}
