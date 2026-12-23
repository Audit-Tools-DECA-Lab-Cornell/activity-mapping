import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import {
	AGE1,
	AGE2,
	BY_ID,
	byIdOf,
	draft,
	entry,
	FOLLOWS,
	NOW,
	PLAY_FORM,
	PLAY_TYPE,
	PROJECT_AGE1,
	question,
	RECORD_ONLY,
	RULE,
	SHADE,
	SITE,
	sourceTag,
	variable
} from "./library-fixtures.mjs";
import { load } from "./support.mjs";

const {
	addLabel,
	alonePicks,
	alsoText,
	ancestorsOf,
	becauseOf,
	clashWithTicked,
	footerNotes,
	groupedEntries,
	listWords,
	refusalSentence,
	rowStates,
	selectionOf,
	selectionProblem,
	tickedVariables,
	tickRefusal
} = await load("features/library/panel.ts");
const { draftContext, libraryCopy, pickVariable } = await load("features/library/pick.ts");
const { libraryGroups } = await load("features/library/model.ts");

const none = () => null;
/** As the editor words it for a draft built on this page: every question in it can be removed. */
const HERE = { removable: () => true, sites: [] };
/** As it words it for questions that came with the draft: Question settings offer no Remove for them. */
const KEPT = { removable: () => false, sites: [] };

/** Each row's state as the panel works it out: every variable alone, then against the ticked ones. */
function states(raw, variables, ticked = [], byId = BY_ID, wording = HERE) {
	const context = draftContext(raw);
	const alone = alonePicks(context, variables, byId, none);
	return rowStates(context, variables.map(entry), alone, new Set(ticked.map(item => item.id)), byId, none, wording);
}

/** A ticked row as clashWithTicked takes it: the variable and its pick alone. */
function tickedRow(raw, item, byId = BY_ID) {
	const pick = pickVariable(draftContext(raw), item, byId);
	assert.equal(pick.ok, true, pick.ok ? "" : pick.reason);
	return { variable: item, pick };
}

/** The draft with Age1 copied in, where the library puts it. */
function withAge1() {
	const pick = pickVariable(draftContext(PLAY_FORM), AGE1, BY_ID, none, NOW);
	assert.equal(pick.ok, true);
	return pick.raw;
}

/** The draft with this form's copy of PlayType1, changed by `change`, in the Play section. */
function withParent(change) {
	const [child, play, notes] = PLAY_FORM.questions;
	const parent = { ...libraryCopy(PLAY_TYPE, NOW), ...change };
	return { raw: draft([child, play, parent, notes]), parent };
}

/** A variable on PlayType1's data column, from the project's own library. */
const PLAY_ALT = variable(
	uuid(110),
	"PlayAlt1",
	{
		label: "Play type (project wording)",
		exportColumn: "Play_Type_1",
		kind: "one",
		options: [
			{ code: "active", label: "Active" },
			{ code: "quiet", label: "Quiet" }
		]
	},
	{ level: "project", group: "Play Type Details", section: "Play" }
);
/** Needs Climb1, which needs PlayType1. */
const LEAF = variable(
	uuid(132),
	"Leaf1",
	{ label: "Leaf", exportColumn: "Leaf", kind: "text", dependsOn: { kind: "answered", question: RULE.id } },
	{ group: "Play Type Details", section: "Play" }
);
/** A Child question on Climate3's data column. */
const SUN = variable(uuid(105), "Sun1", { label: "Child in the sun", exportColumn: "Shade", kind: "text" });
/** Both a display rule and answer options from PlayType1. */
const BOTH = variable(
	uuid(133),
	"PlaySub2",
	{
		label: "Physical play subtype",
		exportColumn: "Play_Subtype_2",
		kind: "one",
		dependsOn: { kind: "equals", question: PLAY_TYPE.id, option: "physical" },
		dynamicFrom: {
			question: PLAY_TYPE.id,
			sets: {
				physical: {
					code: "physical_kinds_2",
					exportColumn: "Play_Subtype_2",
					label: "Physical",
					options: [{ code: "climb", label: "Climbing" }]
				}
			}
		}
	},
	{ group: "Play Type Details", section: "Play" }
);
const MORE = byIdOf([...BY_ID.values(), PLAY_ALT, LEAF, SUN, BOTH]);

test("two ticked children that share a parent add it once, and the footer names both", () => {
	const context = draftContext(PLAY_FORM);
	const entries = [AGE1, FOLLOWS, PLAY_TYPE, RULE].map(entry);
	const ticked = tickedVariables(entries, new Set([RULE.id, FOLLOWS.id]));
	assert.deepEqual(
		ticked.map(item => item.code),
		["PlaySub1", "Climb1"],
		"the ticked rows in the library's order"
	);

	const selection = selectionOf(context, [RULE, FOLLOWS], BY_ID, none, NOW);
	assert.equal(selection.ok, true, selection.reason);
	assert.deepEqual(
		selection.questions.map(item => item.id),
		["Play_Type_1", "Play_Subtype", "Climb_Height"],
		"the parent first, then both children, in the form's order"
	);
	assert.equal(
		selection.raw.questions.filter(item => item.librarySource?.variableId === PLAY_TYPE.id).length,
		1,
		"the shared parent is copied once"
	);
	assert.deepEqual(selection.questions.find(item => item.id === "Climb_Height").dependsOn, {
		kind: "equals",
		question: "Play_Type_1",
		option: "physical"
	});
	assert.equal(selection.questions.find(item => item.id === "Play_Subtype").dynamicFrom.question, "Play_Type_1");

	assert.deepEqual(footerNotes(selection, [RULE, FOLLOWS], BY_ID), [
		"Also adds PlayType1, needed by Climb1 and PlaySub1."
	]);
	assert.equal(addLabel(selection.questions.length), "Add 3 questions");
});

test("the footer counts every question and names each parent with the ticked rows that need it", () => {
	assert.equal(addLabel(0), "Add questions");
	assert.equal(addLabel(1), "Add 1 question");
	assert.equal(addLabel(2), "Add 2 questions");

	// A grandparent comes too, and both ancestors are needed by the one ticked row.
	assert.deepEqual(ancestorsOf(LEAF, MORE), [RULE.id, PLAY_TYPE.id]);
	assert.deepEqual(ancestorsOf(AGE1, MORE), []);
	const context = draftContext(PLAY_FORM);
	const chain = selectionOf(context, [LEAF], MORE, none, NOW);
	assert.equal(chain.ok, true, chain.reason);
	assert.deepEqual(
		chain.questions.map(item => item.id),
		["Play_Type_1", "Climb_Height", "Leaf"]
	);
	assert.deepEqual(footerNotes(chain, [LEAF], MORE), [
		"Also adds PlayType1, needed by Leaf1.",
		"Also adds Climb1, needed by Leaf1."
	]);

	// A parent that is ticked itself is no "also".
	const both = selectionOf(context, [PLAY_TYPE, RULE], BY_ID, none, NOW);
	assert.equal(both.ok, true, both.reason);
	assert.deepEqual(footerNotes(both, [PLAY_TYPE, RULE], BY_ID), []);
	assert.equal(addLabel(both.questions.length), "Add 2 questions");
});

test("ticking Age1 blocks Age2 before it is ticked, naming Age1", () => {
	// The library also holds a Project Age1, so the sentence says which Age1 by its level.
	const reason = "Uses the same data column as Age1 (Universal), which you ticked. Untick Age1 (Universal) first.";
	assert.deepEqual(states(PLAY_FORM, [AGE1, AGE2]).get(AGE2.id), { kind: "available", also: [] });

	const after = states(PLAY_FORM, [AGE1, AGE2], [AGE1]);
	assert.deepEqual(after.get(AGE2.id), { kind: "blocked", reason });
	assert.deepEqual(after.get(AGE1.id), { kind: "available", also: [] }, "a ticked row stays tickable");

	const age1 = tickedRow(PLAY_FORM, AGE1);
	const age2 = pickVariable(draftContext(PLAY_FORM), AGE2, BY_ID);
	assert.equal(clashWithTicked(AGE2, age2, [age1], BY_ID), reason);
	assert.equal(
		clashWithTicked(AGE2, age2, [age1]),
		"Uses the same data column as Age1, which you ticked. Untick Age1 first.",
		"a library with one Age1 needs no level"
	);
	assert.equal(clashWithTicked(AGE1, age1.pick, [age1]), null, "a row never clashes with itself");
	assert.equal(clashWithTicked(AGE2, age2, []), null);
});

test("a clash through a parent's data column names the parent", () => {
	// The row's parent, PlayType1, would land on the ticked PlayAlt1's data column.
	assert.equal(
		clashWithTicked(RULE, pickVariable(draftContext(PLAY_FORM), RULE, MORE), [
			tickedRow(PLAY_FORM, PLAY_ALT, MORE)
		]),
		"Needs PlayType1, which uses the same data column as PlayAlt1, which you ticked. Untick PlayAlt1 first."
	);
	assert.deepEqual(states(PLAY_FORM, [PLAY_ALT, RULE], [PLAY_ALT], MORE).get(RULE.id), {
		kind: "blocked",
		reason: "Needs PlayType1, which uses the same data column as PlayAlt1, which you ticked. Untick PlayAlt1 first."
	});
	// The other way round: the ticked row's parent holds the column.
	assert.deepEqual(states(PLAY_FORM, [PLAY_ALT, RULE], [RULE], MORE).get(PLAY_ALT.id), {
		kind: "blocked",
		reason: "Uses the same data column as PlayType1, which Climb1 adds. Untick Climb1 first."
	});
});

test("a parent that ticked rows share, or that a ticked row brings, is not a clash", () => {
	const context = draftContext(PLAY_FORM);
	assert.equal(clashWithTicked(FOLLOWS, pickVariable(context, FOLLOWS, BY_ID), [tickedRow(PLAY_FORM, RULE)]), null);
	const after = states(PLAY_FORM, [PLAY_TYPE, RULE, FOLLOWS], [RULE]);
	assert.deepEqual(after.get(FOLLOWS.id), {
		kind: "available",
		also: [{ name: "PlayType1", because: "options", by: [] }]
	});
	assert.deepEqual(
		after.get(PLAY_TYPE.id),
		{ kind: "available", also: [] },
		"the parent itself can be ticked beside the row that brings it"
	);
	assert.equal(tickRefusal(context, [RULE], FOLLOWS, BY_ID, none), null);
	assert.equal(tickRefusal(context, [RULE], PLAY_TYPE, BY_ID, none), null);
});

test("a clash names every ticked row that is or brings the question in the way", () => {
	const context = draftContext(PLAY_FORM);
	// Climb1 and PlaySub1 both bring PlayType1, whose data column PlayAlt1 would use: unticking one is not enough.
	const both =
		"Uses the same data column as PlayType1, which Climb1 and PlaySub1 add. Untick Climb1 and PlaySub1 first.";
	assert.deepEqual(states(PLAY_FORM, [RULE, FOLLOWS, PLAY_ALT], [RULE, FOLLOWS], MORE).get(PLAY_ALT.id), {
		kind: "blocked",
		reason: both
	});
	assert.equal(tickRefusal(context, [RULE, FOLLOWS], PLAY_ALT, MORE, none), both);
	assert.deepEqual(states(PLAY_FORM, [RULE, FOLLOWS, PLAY_ALT], [FOLLOWS], MORE).get(PLAY_ALT.id), {
		kind: "blocked",
		reason: "Uses the same data column as PlayType1, which PlaySub1 adds. Untick PlaySub1 first."
	});
	// PlayType1 ticked itself beside Climb1, which needs it: both must go.
	const ticked =
		"Uses the same data column as PlayType1, which you ticked and Climb1 needs. Untick PlayType1 and Climb1 first.";
	assert.deepEqual(states(PLAY_FORM, [PLAY_TYPE, RULE, PLAY_ALT], [PLAY_TYPE, RULE], MORE).get(PLAY_ALT.id), {
		kind: "blocked",
		reason: ticked
	});
	assert.equal(tickRefusal(context, [PLAY_TYPE, RULE], PLAY_ALT, MORE, none), ticked);
});

test("two library variables with one code are told apart by their level", () => {
	// Universal Age1 and the project's own Age1, on its own data column, are both ticked.
	assert.deepEqual(states(PLAY_FORM, [AGE1, PROJECT_AGE1, AGE2], [PROJECT_AGE1, AGE1]).get(AGE2.id), {
		kind: "blocked",
		reason: "Uses the same data column as Age1 (Universal), which you ticked. Untick Age1 (Universal) first."
	});
	assert.equal(
		tickRefusal(draftContext(PLAY_FORM), [PROJECT_AGE1, AGE1], AGE2, BY_ID, none),
		"Uses the same data column as Age1 (Universal), which you ticked. Untick Age1 (Universal) first."
	);
	// A site's variable is named by its site.
	const siteAge = variable(
		uuid(302),
		"Age1",
		{ label: "Child age at Fall Creek", exportColumn: "Child_AgeRange", kind: "text" },
		{ level: "site" }
	);
	const byId = byIdOf([AGE1, AGE2, siteAge]);
	assert.deepEqual(states(PLAY_FORM, [siteAge, AGE2], [siteAge], byId, { ...HERE, sites: [SITE] }).get(AGE2.id), {
		kind: "blocked",
		reason: "Uses the same data column as Age1 (Site · Fall Creek), which you ticked. Untick Age1 (Site · Fall Creek) first."
	});
	const selection = selectionOf(draftContext(withAge1()), [siteAge], byId, none, NOW);
	assert.equal(
		selectionProblem(selection, [siteAge], withAge1(), byId, { ...HERE, sites: [SITE] }),
		"Age1 (Site · Fall Creek) cannot be added now. Uses the same data column as Age1 in this form. Remove Age1 first."
	);
});

test("a parent that shares its code with another library variable is named by its level when it is added", () => {
	// Young1's display rule needs the project's own Age1, which sits beside Universal Age1.
	const young = variable(
		uuid(303),
		"Young1",
		{
			label: "Play of younger children",
			exportColumn: "Young_Play",
			kind: "text",
			dependsOn: { kind: "answered", question: PROJECT_AGE1.id }
		},
		{ level: "project", group: "Play Type Details", section: "Play" }
	);
	const byId = byIdOf([AGE1, PROJECT_AGE1, young]);
	assert.equal(
		alsoText(states(PLAY_FORM, [young], [], byId).get(young.id)),
		"Also adds Age1 (Project), needed for its display rule"
	);
	const alone = selectionOf(draftContext(PLAY_FORM), [young], byId, none, NOW);
	assert.ok(alone.ok);
	assert.deepEqual(footerNotes(alone, [young], byId, HERE), ["Also adds Age1 (Project), needed by Young1."]);
	// With Universal Age1 ticked too, the note still says which Age1 Young1 brings.
	const both = selectionOf(draftContext(PLAY_FORM), [AGE1, young], byId, none, NOW);
	assert.ok(both.ok);
	assert.deepEqual(footerNotes(both, [AGE1, young], byId, HERE), ["Also adds Age1 (Project), needed by Young1."]);
});

test("a variable whose own parent holds its data column or role is the library's to correct", () => {
	// PlayOwn1's display rule needs PlayType1, which is on the same data column.
	const own = variable(
		uuid(111),
		"PlayOwn1",
		{
			label: "Play type, in our words",
			exportColumn: "Play_Type_1",
			kind: "text",
			dependsOn: { kind: "answered", question: PLAY_TYPE.id }
		},
		{ level: "project", group: "Play Type Details", section: "Play" }
	);
	const byId = byIdOf([...BY_ID.values(), own]);
	const reason =
		"Uses the same data column as PlayType1, which it needs. Correct the library variable before adding it.";
	assert.deepEqual(states(PLAY_FORM, [own], [], byId).get(own.id), { kind: "blocked", reason });
	// Other ticked rows are not the cause, so the sentence does not send the person to them.
	assert.equal(tickRefusal(draftContext(PLAY_FORM), [AGE1], own, byId, none), reason);

	// ObsB's display rule needs ObsA, and both record who observed.
	const first = variable(uuid(157), "ObsA", {
		label: "Observer A",
		exportColumn: "Obs_A",
		kind: "text",
		role: "observer"
	});
	const second = variable(uuid(158), "ObsB", {
		label: "Observer B",
		exportColumn: "Obs_B",
		kind: "text",
		role: "observer",
		dependsOn: { kind: "answered", question: first.id }
	});
	assert.deepEqual(states(PLAY_FORM, [second], [], byIdOf([first, second])).get(second.id), {
		kind: "blocked",
		reason: "Records who observed, as ObsA, which it needs, does. A form has one question for that. Correct the library variable before adding it."
	});

	// A holder the sentence cannot place mentions the ticked rows only when there are some.
	const unplaced = { ok: false, kind: "observer", reason: "Plain.", subject: AGE1.id, owner: "elsewhere" };
	assert.equal(
		refusalSentence(unplaced, AGE1, PLAY_FORM, BY_ID, [AGE2]),
		"Records who observed, as another question, which the ticked variables add, does. A form has one question for that. Untick one of them first."
	);
	assert.equal(
		refusalSentence(unplaced, AGE1, PLAY_FORM, BY_ID, []),
		"Records who observed, as another question does. A form has one question for that."
	);
});

test("a zone row left ticked without the row about play beside it names itself and what to do", () => {
	// Age1 made Climate3 tickable in a Record-only draft; then Age1 was unticked, which nothing checks.
	const context = draftContext(RECORD_ONLY);
	const observer = variable(
		uuid(156),
		"Obs1",
		{ label: "Observer", exportColumn: "Observer_1", kind: "text", role: "observer" },
		{ group: "Record Details", section: "Record" }
	);
	const weather = variable(
		uuid(106),
		"Climate1",
		{
			label: "Current weather",
			exportColumn: "Weather",
			kind: "one",
			options: [
				{ code: "sun", label: "Sun" },
				{ code: "rain", label: "Rain" }
			]
		},
		{ group: "Climate Conditions", section: "Climate" }
	);
	const byId = byIdOf([...BY_ID.values(), observer, weather]);
	const stuck =
		"It needs a variable from the Child, Social, Play or Setting section beside it, or this form would ask only about a zone. Tick one, or untick Climate3.";
	const after = states(RECORD_ONLY, [AGE1, SHADE, observer], [SHADE], byId);
	assert.deepEqual(after.get(SHADE.id), { kind: "blocked", reason: stuck });
	assert.equal(after.get(AGE1.id).kind, "available", "ticking Age1 puts it right");

	// The footer names the stuck row, which a search or a folded group may hide.
	const selection = selectionOf(context, [SHADE], byId, none, NOW);
	assert.equal(selection.kind, "round");
	assert.equal(selectionProblem(selection, [SHADE], RECORD_ONLY, byId), `Climate3 cannot be added now. ${stuck}`);

	// A Record row does not help: its refused tick says so and names Climate3. A Child row is fine.
	assert.equal(
		tickRefusal(context, [SHADE], observer, byId, none),
		"Climate3 needs a variable from the Child, Social, Play or Setting section beside it, or this form would ask only about a zone. Tick one, or untick Climate3."
	);
	assert.equal(tickRefusal(context, [SHADE], AGE1, byId, none), null);

	// Two zone rows left ticked are both named.
	assert.deepEqual(states(RECORD_ONLY, [SHADE, weather], [SHADE, weather], byId).get(SHADE.id), {
		kind: "blocked",
		reason: "Climate3 and Climate1 need a variable from the Child, Social, Play or Setting section beside them, or this form would ask only about a zone. Tick one, or untick Climate3 and Climate1."
	});
	// Nothing ticked: a zone row keeps the picker's words.
	assert.match(states(RECORD_ONLY, [SHADE], [], byId).get(SHADE.id).reason, /^A Climate question would leave/);

	// In a zone form, a row about play left ticked is named too.
	const zone = draft([question("weather", "Climate", { kind: "one" }), question("notes", "Record")]);
	const small = byIdOf([AGE1, SHADE]);
	const play = selectionOf(draftContext(zone), [AGE1], small, none, NOW);
	assert.equal(
		selectionProblem(play, [AGE1], zone, small),
		"Age1 cannot be added now. This form asks only about a zone, so map packages use it for the Inventory round. Age1 would make it a form about play events. Untick Age1 first."
	);
});

test("one question may record who observed, so a second observer is blocked by the first", () => {
	const observer = (n, code) =>
		variable(
			uuid(150 + n),
			code,
			{ label: `Observer ${n}`, exportColumn: `Observer_${n}`, kind: "text", role: "observer" },
			{ group: "Record Details", section: "Record" }
		);
	const first = observer(1, "Obs1");
	const second = observer(2, "Obs2");
	const after = states(PLAY_FORM, [first, second], [first], byIdOf([first, second]));
	assert.equal(after.get(second.id).kind, "blocked");
	assert.match(
		after.get(second.id).reason,
		/^Records who observed, as Obs1, which you ticked, does\. A form has one question for that\. Untick Obs1 first\.$/
	);
});

test("Age2 against a form that holds Age1 is blocked: 'Remove Age1 first'", () => {
	const raw = withAge1();
	assert.deepEqual(states(raw, [AGE2]).get(AGE2.id), {
		kind: "blocked",
		reason: "Uses the same data column as Age1 in this form. Remove Age1 first."
	});
	// A question typed by hand holds the column under its own code; the sentence names it.
	const typed = draft([
		question("Child_AgeRange", "Child", { code: "AgeTyped", label: "Age typed by hand" }),
		...PLAY_FORM.questions.slice(1)
	]);
	assert.deepEqual(states(typed, [AGE1]).get(AGE1.id), {
		kind: "blocked",
		reason: "Uses the same data column as AgeTyped in this form. Remove AgeTyped first."
	});
	// A parent on a taken data column: the sentence says which variable it needs.
	const taken = draft([...PLAY_FORM.questions, question("Play_Type_1", "Play", { code: "PlayTyped" })]);
	assert.deepEqual(states(taken, [RULE]).get(RULE.id), {
		kind: "blocked",
		reason: "Needs PlayType1, which uses the same data column as PlayTyped in this form. Remove PlayTyped first."
	});
});

test("a question the editor cannot remove is moved off the data column by its Question ID instead", () => {
	// A copy saved in an earlier visit, or one that came with a published version: Question settings show no
	// Remove for it, but its Question ID, which is its data column, can be changed.
	const raw = withAge1();
	const asked = [];
	const kept = {
		removable: item => {
			asked.push(item.id);
			return false;
		},
		sites: []
	};
	assert.deepEqual(states(raw, [AGE2], [], BY_ID, kept).get(AGE2.id), {
		kind: "blocked",
		reason: "Uses the same data column as Age1 in this form. Change the Question ID of Age1 first."
	});
	assert.deepEqual(asked, ["Child_AgeRange"], "the editor is asked about the question that holds the column");
	const age2 = selectionOf(draftContext(raw), [AGE2], BY_ID, none, NOW);
	assert.equal(
		selectionProblem(age2, [AGE2], raw, BY_ID, KEPT),
		"Age2 cannot be added now. Uses the same data column as Age1 in this form. Change the Question ID of Age1 first."
	);
	// Without the editor's word nothing counts as removable.
	assert.equal(
		refusalSentence(pickVariable(draftContext(raw), AGE2, BY_ID), AGE2, raw, BY_ID),
		"Uses the same data column as Age1 in this form. Change the Question ID of Age1 first."
	);

	// Changing an ID does not free the one question that records who observed, so that sentence has no remedy.
	const first = variable(uuid(185), "ObsKept", {
		label: "Observer kept",
		exportColumn: "Obs_Kept",
		kind: "text",
		role: "observer"
	});
	const second = variable(uuid(186), "ObsNew", {
		label: "Observer new",
		exportColumn: "Obs_New",
		kind: "text",
		role: "observer",
		dependsOn: { kind: "answered", question: RULE.id }
	});
	const ruled = byIdOf([...BY_ID.values(), first, second]);
	const observed = pickVariable(draftContext(PLAY_FORM), first, ruled, none, NOW).raw;
	const leaf = draft([...observed.questions]);
	const refused = pickVariable(draftContext(leaf), second, ruled);
	assert.equal(refused.kind, "observer");
	const parentObserver = { ...refused, subject: RULE.id };
	assert.equal(
		refusalSentence(parentObserver, second, leaf, ruled, [], KEPT),
		"Needs Climb1, which records who observed, as ObsKept in this form does. A form has one question for that."
	);
	assert.equal(
		refusalSentence(parentObserver, second, leaf, ruled, [], HERE),
		"Needs Climb1, which records who observed, as ObsKept in this form does. A form has one question for that. Remove ObsKept first."
	);
});

test("a copy is in this form by its source tag, even after its ID and code were changed", () => {
	const renamed = {
		...libraryCopy(AGE1, NOW),
		id: "my_age",
		exportColumn: "my_age",
		code: "MyAge",
		label: "Age, in our words"
	};
	const [child, ...rest] = PLAY_FORM.questions;
	const raw = draft([child, renamed, ...rest]);
	const after = states(raw, [AGE1, AGE2]);
	assert.deepEqual(after.get(AGE1.id), { kind: "in-form", question: renamed, number: "02" });
	assert.deepEqual(
		after.get(AGE2.id),
		{ kind: "available", also: [] },
		"the renamed copy no longer holds Child_AgeRange"
	);

	// A question coded Age1 without the tag is not Age1's copy.
	const untagged = draft([child, question("age_range", "Child", { code: "Age1", kind: "one" }), ...rest]);
	assert.equal(states(untagged, [AGE1]).get(AGE1.id).kind, "available");
});

test("an edited parent missing the answer a rule needs blocks the child, naming the library's answer", () => {
	const { raw } = withParent({
		label: "Play type 1",
		options: [{ code: "imaginative", label: "Imaginative" }],
		librarySource: sourceTag(PLAY_TYPE, { edited: true })
	});
	// The copy was added on this page, so it can be removed, and the row then brings the library's copy. A new
	// answer typed into the copy would get a code of its own, so adding it back by hand cannot work.
	const back = " Remove that question first. This variable then adds it again from the library.";
	const after = states(raw, [PLAY_TYPE, RULE, LEAF], [], MORE);
	assert.deepEqual(after.get(RULE.id), {
		kind: "blocked",
		reason: `Its display rule needs the answer “Physical” on Play type 1, which this form's copy no longer has.${back}`
	});
	assert.deepEqual(
		after.get(LEAF.id),
		{
			kind: "blocked",
			reason: `Climb1, which it needs, has a display rule that needs the answer “Physical” on Play type 1, which this form's copy no longer has.${back}`
		},
		"a row whose parent's rule is broken says which parent"
	);
	assert.equal(after.get(PLAY_TYPE.id).kind, "in-form");
	// A copy the editor cannot remove has no remedy here: the sentence says what is wrong and stops.
	assert.deepEqual(states(raw, [RULE], [], BY_ID, KEPT).get(RULE.id), {
		kind: "blocked",
		reason: "Its display rule needs the answer “Physical” on Play type 1, which this form's copy no longer has."
	});
	// Nor when the library no longer holds the parent: removing the copy would leave the row nothing to bring.
	// The answer then goes by its code, the only name left for it.
	const gone = byIdOf([RULE]);
	assert.equal(
		refusalSentence(pickVariable(draftContext(raw), RULE, gone), RULE, raw, gone, [], HERE),
		"Its display rule needs the answer “physical” on Play type 1, which this form's copy no longer has."
	);

	const selection = selectionOf(draftContext(raw), [RULE], BY_ID, none, NOW);
	assert.equal(selection.ok, false);
	assert.equal(selection.kind, "parent-changed");
	assert.equal(selection.parent, "Play_Type_1");
	assert.equal(selection.answer, "physical");
});

test("a parent whose answer format changed asks to keep the format, which only removing the copy restores", () => {
	const format =
		"Its display rule needs Primary Play Type 1 to keep the answer format it has in the library. This form's copy has a different one.";
	const back = " Remove that question first. This variable then adds it again from the library.";
	const { raw } = withParent({ kind: "many" });
	assert.deepEqual(states(raw, [RULE]).get(RULE.id), { kind: "blocked", reason: `${format}${back}` });
	assert.deepEqual(states(raw, [RULE], [], BY_ID, KEPT).get(RULE.id), { kind: "blocked", reason: format });

	// A copy of another kind has no answers at all, even one taken from an older revision: never "add it back".
	for (const change of [
		{ kind: "number", options: undefined },
		{ kind: "dateTime", options: undefined, dateTime: { mode: "date", timeZone: "UTC" } },
		{ kind: "text", options: undefined, maxLength: 5 }
	]) {
		const { raw: other } = withParent(change);
		assert.deepEqual(
			states(other, [RULE]).get(RULE.id),
			{ kind: "blocked", reason: `${format}${back}` },
			change.kind
		);
		assert.deepEqual(states(other, [RULE], [], BY_ID, KEPT).get(RULE.id), { kind: "blocked", reason: format });
	}
});

test("answer options that follow a changed parent are worded like a display rule, naming the answer", () => {
	const back = " Remove that question first. This variable then adds it again from the library.";
	// The copy lost Physical, the answer PlaySub1's option set follows.
	const { raw } = withParent({
		label: "Play type 1",
		options: [{ code: "imaginative", label: "Imaginative" }],
		librarySource: sourceTag(PLAY_TYPE, { edited: true })
	});
	assert.deepEqual(states(raw, [FOLLOWS]).get(FOLLOWS.id), {
		kind: "blocked",
		reason: `Its answer options need the answer “Physical” on Play type 1, which this form's copy no longer has.${back}`
	});
	assert.deepEqual(states(raw, [FOLLOWS], [], BY_ID, KEPT).get(FOLLOWS.id), {
		kind: "blocked",
		reason: "Its answer options need the answer “Physical” on Play type 1, which this form's copy no longer has."
	});
	const selection = selectionOf(draftContext(raw), [FOLLOWS], BY_ID, none, NOW);
	assert.equal(
		selectionProblem(selection, [FOLLOWS], raw, BY_ID, KEPT),
		"PlaySub1 cannot be added now. Its answer options need the answer “Physical” on Play type 1, which this form's copy no longer has."
	);

	// A copy that is no longer a single choice keeps no answers for the options to follow.
	const { raw: many } = withParent({ kind: "many" });
	assert.deepEqual(states(many, [FOLLOWS], [], BY_ID, KEPT).get(FOLLOWS.id), {
		kind: "blocked",
		reason: "Its answer options need Primary Play Type 1 to keep the answer format it has in the library. This form's copy has a different one."
	});
	// A row that needs such a variable says which one.
	const below = variable(
		uuid(135),
		"Below1",
		{ label: "Below", exportColumn: "Below", kind: "text", dependsOn: { kind: "answered", question: FOLLOWS.id } },
		{ group: "Play Type Details", section: "Play" }
	);
	assert.deepEqual(states(raw, [below], [], byIdOf([...BY_ID.values(), below]), KEPT).get(below.id), {
		kind: "blocked",
		reason: "PlaySub1, which it needs, has answer options that need the answer “Physical” on Play type 1, which this form's copy no longer has."
	});
});

test("a renamed tagged parent is used as it is: the child adds nothing else and its rule follows the new ID", () => {
	const { raw, parent } = withParent({
		id: "custom_play",
		exportColumn: "custom_play",
		code: "Renamed",
		label: "My play"
	});
	const after = states(raw, [PLAY_TYPE, RULE]);
	const state = after.get(RULE.id);
	assert.deepEqual(state, { kind: "available", also: [] });
	assert.equal(alsoText(state), null);
	assert.deepEqual(after.get(PLAY_TYPE.id), { kind: "in-form", question: parent, number: "03" });

	const selection = selectionOf(draftContext(raw), [RULE], BY_ID, none, NOW);
	assert.equal(selection.ok, true, selection.reason);
	assert.equal(selection.questions.length, 1);
	assert.deepEqual(selection.questions[0].dependsOn, { kind: "equals", question: "custom_play", option: "physical" });
	assert.deepEqual(footerNotes(selection, [RULE], BY_ID), []);
});

test("a zone question refused alone for the round is offered once a play question is ticked", () => {
	const context = draftContext(RECORD_ONLY);
	const round = pickVariable(context, SHADE, BY_ID);
	assert.equal(round.ok, false);
	assert.equal(round.kind, "round");

	const before = states(RECORD_ONLY, [AGE1, SHADE]);
	assert.deepEqual(before.get(SHADE.id), { kind: "blocked", reason: round.reason });
	assert.match(before.get(SHADE.id).reason, /^A Climate question would leave this form asking only about a zone/);
	assert.equal(before.get(AGE1.id).kind, "available");

	const after = states(RECORD_ONLY, [AGE1, SHADE], [AGE1]);
	assert.deepEqual(after.get(SHADE.id), { kind: "available", also: [] });
	assert.equal(tickRefusal(context, [AGE1], SHADE, BY_ID, none), null);
	assert.equal(tickRefusal(context, [], SHADE, BY_ID, none), round.reason);

	const selection = selectionOf(context, [AGE1, SHADE], BY_ID, none, NOW);
	assert.equal(selection.ok, true, selection.reason);
	assert.deepEqual(
		selection.questions.map(item => item.id),
		["Child_AgeRange", "Shade"]
	);
});

test("a ticked zone question offered only beside a play question still blocks a row on its data column", () => {
	// Climate3 is ticked once Age1 is; Sun1 would use Climate3's data column, so the pair cannot be added.
	const after = states(RECORD_ONLY, [AGE1, SHADE, SUN], [AGE1, SHADE], MORE);
	assert.equal(after.get(SHADE.id).kind, "available");
	assert.deepEqual(after.get(SUN.id), {
		kind: "blocked",
		reason: "Uses the same data column as Climate3, which you ticked. Untick Climate3 first."
	});
});

test("tickRefusal: null when the row joins the ticked ones, a sentence naming the clash when it cannot", () => {
	const context = draftContext(PLAY_FORM);
	assert.equal(tickRefusal(context, [], AGE1, BY_ID, none), null);
	assert.equal(tickRefusal(context, [RULE], FOLLOWS, BY_ID, none), null);
	assert.equal(tickRefusal(context, [AGE1], AGE1, BY_ID, none), null, "the row itself among the ticked ones");

	// A row already in the form is refused in the picker's words.
	const inForm = tickRefusal(draftContext(withAge1()), [], AGE1, BY_ID, none);
	assert.match(inForm, /^Age1 is already in this form\./);

	const reason = tickRefusal(context, [AGE1], AGE2, BY_ID, none);
	assert.equal(typeof reason, "string");
	// Ticking two variables that share a data column names the first (LIBRARY-UI.md 5.1). Age1 is ticked, not
	// in the form, so the sentence cannot point at "another question in this form".
	assert.equal(
		reason,
		"Uses the same data column as Age1 (Universal), which you ticked. Untick Age1 (Universal) first."
	);
});

test("a tick refused by the ticked rows names the row or the parent that holds the column", () => {
	const context = draftContext(PLAY_FORM);
	// Climb1 brings PlayType1; PlayAlt1 on PlayType1's column is refused naming Climb1 as the one to untick.
	const alt = variable(uuid(170), "PlayAlt1", {
		label: "Play type, again",
		exportColumn: "Play_Type_1",
		kind: "text"
	});
	const byId = byIdOf([...BY_ID.values(), alt]);
	assert.equal(
		tickRefusal(context, [RULE], alt, byId, none),
		"Uses the same data column as PlayType1, which Climb1 adds. Untick Climb1 first."
	);
	// Two observers: the second names the first, which is ticked, not in the form.
	const observer = (n, code) =>
		variable(uuid(175 + n), code, {
			label: `Observer ${n}`,
			exportColumn: `Obs_${n}`,
			kind: "text",
			role: "observer"
		});
	const [first, second] = [observer(1, "Obs1"), observer(2, "Obs2")];
	assert.equal(
		tickRefusal(context, [first], second, byIdOf([first, second]), none),
		"Records who observed, as Obs1, which you ticked, does. A form has one question for that. Untick Obs1 first."
	);
});

test("when the ticked rows no longer fit the draft, a tick and the footer say which ticked row is stuck", () => {
	// Climb1 was ticked; then a question typed by hand took PlayType1's data column.
	const typed = draft([
		...PLAY_FORM.questions,
		question("Play_Type_1", "Play", { code: "PlayTyped", label: "Play typed by hand" })
	]);
	const context = draftContext(typed);
	// Ticking Age1 is refused because of Climb1's parent, not Age1's: the sentence says so.
	assert.equal(
		tickRefusal(context, [RULE], AGE1, BY_ID, none, HERE),
		"PlayType1, which Climb1 adds, uses the same data column as PlayTyped in this form. Remove PlayTyped first."
	);
	const selection = selectionOf(context, [RULE], BY_ID, none, NOW);
	assert.equal(selection.ok, false);
	assert.equal(
		selectionProblem(selection, [RULE], typed, BY_ID, HERE),
		"Climb1 cannot be added now. Needs PlayType1, which uses the same data column as PlayTyped in this form. Remove PlayTyped first."
	);
	const age2 = selectionOf(draftContext(withAge1()), [AGE2], BY_ID, none, NOW);
	assert.equal(
		selectionProblem(age2, [AGE2], withAge1(), BY_ID, HERE),
		"Age2 cannot be added now. Uses the same data column as Age1 in this form. Remove Age1 first."
	);
	// A refusal about nothing ticked keeps the picker's words.
	assert.equal(selectionProblem({ ok: false, kind: "checks", reason: "Plain." }, [AGE1], PLAY_FORM, BY_ID), "Plain.");
});

test("alsoText says what each parent is needed for", () => {
	assert.equal(becauseOf(RULE, PLAY_TYPE.id), "rule");
	assert.equal(becauseOf(FOLLOWS, PLAY_TYPE.id), "options");
	assert.equal(becauseOf(BOTH, PLAY_TYPE.id), "both");
	assert.equal(becauseOf(LEAF, PLAY_TYPE.id), null, "a grandparent is not named by the row's own rule");
	assert.equal(becauseOf(AGE1, PLAY_TYPE.id), null);

	const parent = (name, because, by = []) => ({ name, because, by });
	const available = (...also) => ({ kind: "available", also });
	assert.equal(alsoText(available(parent("PlayType1", "rule"))), "Also adds PlayType1, needed for its display rule");
	assert.equal(
		alsoText(available(parent("PlayType1", "options"))),
		"Also adds PlayType1, needed for its answer options"
	);
	assert.equal(
		alsoText(available(parent("PlayType1", "both"))),
		"Also adds PlayType1, needed for its display rule and answer options"
	);
	assert.equal(
		alsoText(available(parent("Climb1", "rule"), parent("Age1", "rule"))),
		"Also adds Climb1 and Age1, needed for its display rule"
	);
	assert.equal(
		alsoText(available(parent("Climb1", "rule"), parent("PlayType1", null, ["Climb1"]))),
		"Also adds Climb1, needed for its display rule, and PlayType1, needed by Climb1"
	);
	assert.equal(alsoText(available(parent("PlayType1", null))), "Also adds PlayType1");
	assert.equal(alsoText(available()), null);

	// From the row states: a parent a tick would bring, with what it is needed for.
	const after = states(PLAY_FORM, [RULE, FOLLOWS, BOTH, LEAF], [], MORE);
	assert.equal(alsoText(after.get(RULE.id)), "Also adds PlayType1, needed for its display rule");
	assert.equal(alsoText(after.get(FOLLOWS.id)), "Also adds PlayType1, needed for its answer options");
	assert.equal(alsoText(after.get(BOTH.id)), "Also adds PlayType1, needed for its display rule and answer options");
	// The grandparent is needed by the parent that brings it, not by Leaf1's display rule.
	assert.equal(
		alsoText(after.get(LEAF.id)),
		"Also adds Climb1, needed for its display rule, and PlayType1, needed by Climb1"
	);
	// A ticked parent is no longer "also".
	assert.equal(alsoText(states(PLAY_FORM, [PLAY_TYPE, RULE], [PLAY_TYPE]).get(RULE.id)), null);
});

test("a row whose rule and options name different parents says what each added one is for", () => {
	// PlaySub3's display rule names Age1 and its answer options follow PlayType1.
	const mixed = variable(
		uuid(134),
		"PlaySub3",
		{
			label: "Play subtype for the youngest",
			exportColumn: "Play_Subtype_3",
			kind: "one",
			dependsOn: { kind: "equals", question: AGE1.id, option: "age_0_2" },
			dynamicFrom: {
				question: PLAY_TYPE.id,
				sets: {
					physical: {
						code: "physical_kinds_3",
						exportColumn: "Play_Subtype_3",
						label: "Physical",
						options: [{ code: "run", label: "Running" }]
					}
				}
			}
		},
		{ group: "Play Type Details", section: "Play" }
	);
	const byId = byIdOf([...MORE.values(), mixed]);
	const copied = item => pickVariable(draftContext(PLAY_FORM), item, byId, none, NOW).raw;
	// Only the parent that is not in the form yet is added, and only its own use is named.
	assert.equal(
		alsoText(states(copied(AGE1), [mixed], [], byId).get(mixed.id)),
		"Also adds PlayType1, needed for its answer options"
	);
	assert.equal(
		alsoText(states(copied(PLAY_TYPE), [mixed], [], byId).get(mixed.id)),
		"Also adds Age1 (Universal), needed for its display rule"
	);
	assert.equal(
		alsoText(states(PLAY_FORM, [mixed], [], byId).get(mixed.id)),
		"Also adds Age1 (Universal), needed for its display rule, and PlayType1, needed for its answer options"
	);
	// Answer options that follow a parent with its own rule: the grandparent is needed by that parent.
	const middle = variable(
		uuid(136),
		"Climb2",
		{
			label: "Climbing kind",
			exportColumn: "Climb_Kind",
			kind: "one",
			options: [
				{ code: "tree", label: "Tree" },
				{ code: "frame", label: "Frame" }
			],
			dependsOn: { kind: "equals", question: PLAY_TYPE.id, option: "physical" }
		},
		{ group: "Play Type Details", section: "Play" }
	);
	const deeper = variable(
		uuid(137),
		"Climb3",
		{
			label: "Climbing detail",
			exportColumn: "Climb_Detail",
			kind: "one",
			dynamicFrom: {
				question: middle.id,
				sets: {
					tree: {
						code: "tree_kinds",
						exportColumn: "Climb_Detail",
						label: "Tree",
						options: [{ code: "oak", label: "Oak" }]
					}
				}
			}
		},
		{ group: "Play Type Details", section: "Play" }
	);
	const withDeeper = byIdOf([...byId.values(), middle, deeper]);
	const state = states(PLAY_FORM, [deeper], [], withDeeper).get(deeper.id);
	assert.deepEqual(state, {
		kind: "available",
		also: [
			{ name: "Climb2", because: "options", by: [] },
			{ name: "PlayType1", because: null, by: ["Climb2"] }
		]
	});
	assert.equal(alsoText(state), "Also adds Climb2, needed for its answer options, and PlayType1, needed by Climb2");
});

test("listWords joins words as a sentence does", () => {
	assert.equal(listWords([]), "");
	assert.equal(listWords(["Age1"]), "Age1");
	assert.equal(listWords(["Age1", "Age2"]), "Age1 and Age2");
	assert.equal(listWords(["Age1", "Age2", "Climb1"]), "Age1, Age2 and Climb1");
});

test("groupedEntries groups rows by their exact group name, in libraryGroups' order", () => {
	const rows = [
		["Pz", "Play-Details"],
		["Pa", "Play Details"],
		["Ca", "Climate Conditions"],
		["Pb", "Play Details"],
		["Tc", "Target Child Details"]
	].map(([code, group], index) =>
		entry(variable(uuid(400 + index), code, { label: code, exportColumn: code, kind: "text" }, { group }))
	);
	const groups = groupedEntries(rows);
	assert.deepEqual(
		groups.map(group => group.name),
		libraryGroups(rows).map(group => group.name)
	);
	assert.deepEqual(
		groups.map(group => [group.name, group.slug, group.entries.map(row => row.variable.code)]),
		[
			["Climate Conditions", "climate-conditions", ["Ca"]],
			["Play Details", "play-details", ["Pa", "Pb"]],
			["Play-Details", "play-details-2", ["Pz"]],
			["Target Child Details", "target-child-details", ["Tc"]]
		],
		"two names with one slug stay two groups; rows keep the order given"
	);
	// Only the shown rows' groups: a group a search leaves empty is not listed.
	assert.deepEqual(
		groupedEntries(rows.filter(row => row.variable.group !== "Play Details")).map(group => group.name),
		["Climate Conditions", "Play-Details", "Target Child Details"]
	);
	assert.deepEqual(groupedEntries([]), []);
});

test("refusalSentence words data-column and changed-parent refusals and keeps the picker's words otherwise", () => {
	const context = draftContext(PLAY_FORM);
	const raw = PLAY_FORM;
	const sentence = (pick, row, byId = BY_ID, from = raw) => refusalSentence(pick, row, from, byId);

	const missing = pickVariable(context, RULE, new Map());
	assert.equal(missing.kind, "missing-parent");
	assert.equal(sentence(missing, RULE, new Map()), missing.reason);

	const cyclic = {
		...PLAY_TYPE,
		settings: { ...PLAY_TYPE.settings, dependsOn: { kind: "answered", question: RULE.id } }
	};
	const cycle = pickVariable(context, RULE, byIdOf([cyclic]));
	assert.equal(cycle.kind, "cycle");
	assert.equal(sentence(cycle, RULE), cycle.reason);

	const round = pickVariable(draftContext(RECORD_ONLY), SHADE, BY_ID);
	assert.equal(sentence(round, SHADE, BY_ID, RECORD_ONLY), round.reason);

	const wide = variable(uuid(160), "Wide1", {
		label: "Too many columns",
		exportColumn: "Wide",
		kind: "one",
		columns: 7,
		options: [
			{ code: "a", label: "A" },
			{ code: "b", label: "B" }
		]
	});
	const checks = pickVariable(context, wide, BY_ID);
	assert.equal(checks.kind, "checks");
	assert.equal(sentence(checks, wide), checks.reason);

	// A data-column refusal with no question holding it (option sets on another column).
	const sets = structuredClone(FOLLOWS);
	sets.settings.dynamicFrom.sets.physical.exportColumn = "Elsewhere";
	const ownSets = pickVariable(context, sets, BY_ID);
	assert.equal(ownSets.kind, "data-column");
	assert.equal(ownSets.owner, undefined);
	assert.equal(sentence(ownSets, sets), ownSets.reason);

	// An observer refusal keeps the picker's sentence, which names the question that holds the role.
	const observer = variable(uuid(155), "Obs3", {
		label: "Observer",
		exportColumn: "Observer_3",
		kind: "text",
		role: "observer"
	});
	const withObserver = draft([
		...PLAY_FORM.questions,
		question("observer", "Record", { extra: { role: "observer" } })
	]);
	const observed = pickVariable(draftContext(withObserver), observer, BY_ID);
	assert.equal(observed.kind, "observer");
	assert.equal(sentence(observed, observer, BY_ID, withObserver), observed.reason);

	// Kinds the design does not word, given directly.
	for (const kind of ["ambiguous-parent", "no-data-column", "in-form"]) {
		const reason = `The picker's own words for ${kind}.`;
		assert.equal(refusalSentence({ ok: false, kind, reason }, AGE1, raw, BY_ID), reason);
	}
	// A changed parent the picker could not point at keeps the picker's words too.
	const vague = { ok: false, kind: "parent-changed", reason: "A parent question changed.", subject: RULE.id };
	assert.equal(refusalSentence(vague, RULE, raw, BY_ID), vague.reason);
});

test("selectionOf: nothing for no ticks; every copy stamped with the given copy time", () => {
	const context = draftContext(PLAY_FORM);
	assert.equal(selectionOf(context, [], BY_ID, none, NOW), null);

	const at = "2026-12-24T08:30:00.000Z";
	const selection = selectionOf(context, [RULE, FOLLOWS, AGE1], BY_ID, none, at);
	assert.equal(selection.ok, true, selection.reason);
	assert.equal(selection.questions.length, 4);
	for (const copy of selection.questions) {
		assert.equal(copy.librarySource.copiedAt, at);
		assert.equal(copy.librarySource.edited, false);
	}
	assert.equal(PLAY_FORM.questions.length, 3, "the draft given is not changed");

	const refused = selectionOf(context, [AGE1, AGE2], BY_ID, none, at);
	assert.equal(refused.ok, false);
	assert.equal(refused.kind, "data-column");
});

test("a variable the panel could not check alone is blocked with a way out", () => {
	const context = draftContext(PLAY_FORM);
	const after = rowStates(context, [entry(AGE1)], new Map(), new Set(), BY_ID, none);
	assert.deepEqual(after.get(AGE1.id), {
		kind: "blocked",
		reason: "This variable could not be checked. Close the library and open it again."
	});
});
