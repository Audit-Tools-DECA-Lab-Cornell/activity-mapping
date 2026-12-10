import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import { load } from "./support.mjs";

const { draftContext, libraryCopy, pickVariable, refusalOf, removalRefusal } = await load("features/library/pick.ts");
const { removeQuestion } = await load("features/forms/raw.ts");
const { questionSchema, validateFormDefinition } = await load("lib/forms/index.ts");
const { toForm } = await load("features/forms/model.ts");

const ORG = uuid(1);

function variable(id, code, settings, more = {}) {
	return {
		id,
		level: more.level ?? "universal",
		organization_id: more.level && more.level !== "universal" ? ORG : null,
		project_id: null,
		site_id: null,
		code,
		group: more.group ?? "Target Child Details",
		section: more.section ?? "Child",
		revision: 1,
		settings: { source: "Variable Library.xlsx · B61", ...settings }
	};
}

const AGE1 = variable(uuid(101), "Age1", {
	label: "Child Age range",
	hint: "Choose most appropriate range",
	exportColumn: "Child_AgeRange",
	kind: "one",
	options: [
		{ code: "age_0_2", label: "0-2 yrs" },
		{ code: "age_3_5", label: "3-5 yrs" }
	]
});
const AGE2 = variable(uuid(102), "Age2", {
	label: "Child Age Range",
	exportColumn: "Child_AgeRange",
	kind: "one",
	options: [
		{ code: "age_0_5", label: "0-5 yrs" },
		{ code: "age_6_12", label: "6-12 yrs" }
	]
});
const PLAY_TYPE = variable(
	uuid(103),
	"PlayType1",
	{
		label: "Primary Play Type 1",
		exportColumn: "Play_Type_1",
		kind: "one",
		options: [
			{ code: "physical", label: "Physical" },
			{ code: "imaginative", label: "Imaginative" }
		]
	},
	{ group: "Play Type Details", section: "Play" }
);
const SHADE = variable(
	uuid(104),
	"Climate3",
	{
		label: "Shade conditions",
		exportColumn: "Shade",
		kind: "one",
		options: [
			{ code: "sun", label: "Full sun" },
			{ code: "shade", label: "Full shade" }
		]
	},
	{ group: "Climate Conditions", section: "Climate" }
);
/** The same code as Universal Age1 on the project's own level: a separate variable with its own data column. */
const PROJECT_AGE1 = variable(
	uuid(301),
	"Age1",
	{
		label: "Child age (project wording)",
		exportColumn: "Project_Age",
		kind: "one",
		options: [
			{ code: "young", label: "Younger than five" },
			{ code: "older", label: "Five or older" }
		]
	},
	{ level: "project" }
);
const BY_ID = new Map([AGE1, AGE2, PLAY_TYPE, SHADE, PROJECT_AGE1].map(entry => [entry.id, entry]));

function question(id, act, more = {}) {
	return {
		id,
		code: more.code ?? id,
		exportColumn: more.exportColumn ?? id,
		act,
		label: more.label ?? `Question ${id}`,
		kind: more.kind ?? "text",
		...(more.kind === "one" || more.kind === "many"
			? {
					options: [
						{ code: "yes", label: "Yes" },
						{ code: "no", label: "No" }
					]
				}
			: {}),
		source: "Added in Activity Maps — no workbook row",
		...more.extra
	};
}

function draft(questions) {
	return {
		columnNaming: "questionId",
		version: "test-v2",
		title: "Test form",
		summary: "A form for the copy rules.",
		source: "Unit test",
		status: "draft",
		inclusion: "Included for the test.",
		questions
	};
}

const PLAY_FORM = draft([
	question("target_child", "Child", { label: "Target child" }),
	question("play_kind", "Play", { label: "Play kind", kind: "one" }),
	question("notes", "Record", { label: "Notes" })
]);

function added(raw, entry) {
	const pick = pickVariable(draftContext(raw), entry, BY_ID);
	assert.equal(pick.ok, true, pick.ok ? "" : pick.reason);
	return pick;
}

test("the copy takes its ID and data column from the variable's data column, and the variable's code and section", () => {
	const copy = libraryCopy(AGE1);
	assert.deepEqual(copy, {
		id: "Child_AgeRange",
		code: "Age1",
		exportColumn: "Child_AgeRange",
		act: "Child",
		label: "Child Age range",
		hint: "Choose most appropriate range",
		kind: "one",
		options: [
			{ code: "age_0_2", label: "0-2 yrs" },
			{ code: "age_3_5", label: "3-5 yrs" }
		],
		source: "Variable Library.xlsx · B61"
	});
	assert.equal(questionSchema.safeParse(copy).success, true);
});

test("the copy carries free-text provenance only, never a source tag", () => {
	const copy = libraryCopy(AGE1);
	assert.equal("librarySource" in copy, false);
	assert.equal(JSON.stringify(copy).includes(AGE1.id), false, "the variable's identity is not stored");
	assert.equal(copy.source, AGE1.settings.source);
});

test("supported settings are copied as stored; null and empty ones are left out", () => {
	const number = variable(
		uuid(120),
		"Temp1",
		{
			label: "Air temperature",
			exportColumn: "Air_Temp",
			kind: "number",
			numberMode: "decimal",
			min: -40,
			max: 60,
			required: true,
			hint: "",
			placeholder: null,
			protocolFlag: "Confirm the thermometer with the lab.",
			optionsPending: null,
			options: []
		},
		{ section: "Climate" }
	);
	assert.deepEqual(libraryCopy(number), {
		id: "Air_Temp",
		code: "Temp1",
		exportColumn: "Air_Temp",
		act: "Climate",
		label: "Air temperature",
		kind: "number",
		numberMode: "decimal",
		required: true,
		min: -40,
		max: 60,
		source: "Variable Library.xlsx · B61",
		protocolFlag: "Confirm the thermometer with the lab."
	});

	const when = variable(
		uuid(121),
		"Time1",
		{
			label: "Observation time",
			exportColumn: "Obs_Time",
			kind: "dateTime",
			valueSource: "captureTime",
			dateTime: { mode: "time", timeZone: "America/New_York" }
		},
		{ section: "Record" }
	);
	const copy = libraryCopy(when);
	assert.deepEqual(copy.dateTime, { mode: "time", timeZone: "America/New_York" });
	assert.equal(copy.valueSource, "captureTime");

	const text = variable(uuid(122), "Note1", {
		label: "Observer",
		exportColumn: "Observer_Name",
		kind: "text",
		role: "observer",
		maxLength: 80,
		rows: 2,
		placeholder: "Initials",
		openedBy: "Shown because a child was seen"
	});
	const observer = libraryCopy(text);
	assert.equal(observer.role, "observer");
	assert.equal(observer.rows, 2);
	assert.equal(observer.placeholder, "Initials");
	assert.equal("openedBy" in observer, false, "a note shown by a display rule needs the rule");
});

test("a copy lands at the end of its form section, or where its section falls in the form", () => {
	const child = added(PLAY_FORM, AGE1);
	assert.deepEqual(
		child.raw.questions.map(entry => entry.id),
		["target_child", "Child_AgeRange", "play_kind", "notes"]
	);
	assert.equal(child.question.id, "Child_AgeRange");

	const play = added(PLAY_FORM, PLAY_TYPE);
	assert.deepEqual(
		play.raw.questions.map(entry => entry.id),
		["target_child", "play_kind", "Play_Type_1", "notes"]
	);

	// No Child question yet: Child comes before every other section.
	const recordOnly = draft([question("notes", "Record")]);
	assert.deepEqual(
		added(recordOnly, AGE1).raw.questions.map(entry => entry.id),
		["Child_AgeRange", "notes"]
	);
	// No Climate question: after the last question of an earlier section.
	assert.deepEqual(
		added(PLAY_FORM, SHADE).raw.questions.map(entry => entry.id),
		["target_child", "play_kind", "Shade", "notes"]
	);
});

test("the draft with the copy passes the form's checks and is changed only by the copy", () => {
	const pick = added(PLAY_FORM, AGE1);
	assert.deepEqual(validateFormDefinition(toForm(pick.raw)), []);
	assert.deepEqual(
		pick.raw.questions.filter(entry => entry.id !== "Child_AgeRange"),
		PLAY_FORM.questions,
		"no other question changes"
	);
	assert.equal(PLAY_FORM.questions.length, 3, "the draft given is not changed");
});

test("Age2 is refused after Age1: they share a data column, and the refusal names the question that holds it", () => {
	const withAge1 = added(PLAY_FORM, AGE1).raw;
	const refusal = refusalOf(draftContext(withAge1), AGE2, BY_ID);
	assert.equal(refusal?.kind, "data-column");
	assert.equal(
		refusal?.reason,
		"Question 02, “Child Age range”, already uses the data column Child_AgeRange. Two questions in a form cannot share a data column."
	);
	const pick = pickVariable(draftContext(withAge1), AGE2, BY_ID);
	assert.equal(pick.ok, false);
	// And the same variable twice: the form already holds its data column.
	assert.equal(refusalOf(draftContext(withAge1), AGE1, BY_ID)?.kind, "data-column");
});

test("a question ID, a data column or a dynamic option set's column all count, whoever's question holds it", () => {
	const byId = draft([question("Child_AgeRange", "Record", { label: "Age typed by hand" })]);
	assert.equal(refusalOf(draftContext(byId), AGE1, BY_ID)?.kind, "data-column");

	const byColumn = draft([question("age", "Record", { exportColumn: "Child_AgeRange" })]);
	assert.equal(refusalOf(draftContext(byColumn), AGE1, BY_ID)?.kind, "data-column");

	const bySet = draft([
		question("play_kind", "Play", { kind: "one" }),
		question("subtype", "Play", {
			kind: "one",
			extra: {
				options: [],
				dynamicFrom: {
					question: "play_kind",
					sets: {
						yes: {
							code: "kinds",
							exportColumn: "Child_AgeRange",
							label: "Kinds",
							options: [
								{ code: "a", label: "A" },
								{ code: "b", label: "B" }
							]
						}
					}
				}
			}
		})
	]);
	const refusal = refusalOf(draftContext(bySet), AGE1, BY_ID);
	assert.equal(refusal?.kind, "data-column");
	assert.match(refusal?.reason ?? "", /^Question 02, “Question subtype”,/);
});

test("library identity is never inferred from a code: a variable on another data column can join beside it", () => {
	// A question coded Age1 on its own data column does not make Universal Age1 "already in the form".
	const workbook = draft([question("age_range", "Child", { code: "Age1", label: "Age range", kind: "one" })]);
	assert.equal(refusalOf(draftContext(workbook), AGE1, BY_ID), null);
	// Universal Age1 and the project's Age1 are different variables on different data columns.
	const withUniversal = added(PLAY_FORM, AGE1).raw;
	const both = added(withUniversal, PROJECT_AGE1).raw;
	assert.deepEqual(
		both.questions.filter(entry => entry.code === "Age1").map(entry => entry.id),
		["Child_AgeRange", "Project_Age"]
	);
});

test("a variable with a display rule or options that follow another answer is refused, and says why", () => {
	const rule = variable(
		uuid(130),
		"Climb1",
		{
			label: "Climbing height",
			exportColumn: "Climb_Height",
			kind: "one",
			options: [
				{ code: "low", label: "Low" },
				{ code: "high", label: "High" }
			],
			dependsOn: { kind: "equals", question: PLAY_TYPE.id, option: "physical" },
			openedBy: "Shown because the play is physical"
		},
		{ section: "Play" }
	);
	const refusal = refusalOf(draftContext(PLAY_FORM), rule, BY_ID);
	assert.equal(refusal?.kind, "display-rule");
	assert.equal(
		refusal?.reason,
		"Shown when PlayType1 (Primary Play Type 1) is “Physical”. A variable with a display rule needs the variable its rule names in the form too, and adding the two together is not available yet."
	);

	const follows = variable(
		uuid(131),
		"PlaySub1",
		{
			label: "Play subtype",
			exportColumn: "Play_Subtype",
			kind: "one",
			dynamicFrom: {
				question: PLAY_TYPE.id,
				sets: {
					physical: {
						code: "physical_kinds",
						exportColumn: "Play_Subtype",
						label: "Physical",
						options: [{ code: "run", label: "Running" }]
					}
				}
			}
		},
		{ section: "Play" }
	);
	const followsRefusal = refusalOf(draftContext(PLAY_FORM), follows, BY_ID);
	assert.equal(followsRefusal?.kind, "follows-answer");
	assert.match(
		followsRefusal?.reason ?? "",
		/^Its options follow the answer to PlayType1 \(Primary Play Type 1\)\. /
	);
	assert.match(followsRefusal?.reason ?? "", /not available yet\.$/);

	// Even when the variable the rule names is not in this library's read.
	const orphan = {
		...rule,
		id: uuid(132),
		settings: { ...rule.settings, dependsOn: { kind: "answered", question: uuid(999) } }
	};
	assert.match(
		refusalOf(draftContext(PLAY_FORM), orphan, BY_ID)?.reason ?? "",
		/^Shown when a variable this library does not list has an answer\./
	);
});

test("a variable without a data column cannot become a question", () => {
	const blank = variable(uuid(140), "Blank1", { label: "No column", exportColumn: "", kind: "text" });
	assert.equal(refusalOf(draftContext(PLAY_FORM), blank, BY_ID)?.kind, "no-data-column");
});

test("a form keeps one question that records who observed", () => {
	const observerVariable = variable(uuid(150), "Observer1", {
		label: "Observer initials",
		exportColumn: "Observer_Initials",
		kind: "text",
		role: "observer"
	});
	const withObserver = draft([
		question("observer", "Record", { label: "Observer", extra: { role: "observer" } }),
		...PLAY_FORM.questions
	]);
	const refusal = refusalOf(draftContext(withObserver), observerVariable, BY_ID);
	assert.equal(refusal?.kind, "observer");
	assert.equal(
		refusal?.reason,
		"Question 01, “Observer”, already records who observed. A form has one question for that."
	);
	assert.equal(refusalOf(draftContext(PLAY_FORM), observerVariable, BY_ID), null);
});

test("a copy never turns a play form into an inventory form, or the other way round", () => {
	const zone = draft([
		question("weather", "Climate", { label: "Weather", kind: "one" }),
		question("loose_parts", "Inventory", { label: "Loose parts", kind: "one" }),
		question("notes", "Record", { label: "Notes" })
	]);
	const toPlay = refusalOf(draftContext(zone), AGE1, BY_ID);
	assert.equal(toPlay?.kind, "round");
	assert.equal(
		toPlay?.reason,
		"This form asks only about a zone, so map packages use it for the Inventory round. A Child question would make it a form about play events."
	);
	assert.equal(refusalOf(draftContext(zone), SHADE, BY_ID), null, "a zone question stays in a zone form");

	const recordOnly = draft([question("notes", "Record")]);
	const toZone = refusalOf(draftContext(recordOnly), SHADE, BY_ID);
	assert.equal(toZone?.kind, "round");
	assert.match(toZone?.reason ?? "", /^A Climate question would leave this form asking only about a zone/);
	assert.equal(refusalOf(draftContext(PLAY_FORM), SHADE, BY_ID), null, "a play form can ask about the climate");
});

test("removing a copy never changes the round either: Age1 then Climate3 in a Record-only draft", () => {
	const recordOnly = draft([question("notes", "Record")]);
	const withAge = added(recordOnly, AGE1).raw;
	const both = added(withAge, SHADE).raw;
	assert.deepEqual(
		both.questions.map(entry => entry.id),
		["Child_AgeRange", "Shade", "notes"]
	);
	const reason =
		"Removing it would leave this form asking only about a zone, so map packages would use it for the Inventory round instead.";

	// Removing Age1 first would leave the Climate question and Notes: a form about a zone only.
	assert.equal(
		removalRefusal(both, "Child_AgeRange", () => true),
		`${reason} Remove the questions in the Climate section first.`
	);
	// Removing the zone questions first is suggested only when the editor lets every one of them go.
	assert.equal(removalRefusal(both, "Child_AgeRange"), reason, "the editor's removal rule not given");
	assert.equal(
		removalRefusal(both, "Child_AgeRange", entry => entry.id !== "Shade"),
		reason,
		"a zone question that cannot be removed"
	);
	// The other order keeps a play form all the way back to where it started.
	assert.equal(removalRefusal(both, "Shade"), null);
	assert.equal(removalRefusal(removeQuestion(both, "Shade"), "Child_AgeRange"), null);
	assert.equal(removalRefusal(both, "notes"), null, "the Record section belongs to every form");

	const twoZoneSections = draft([
		question("child", "Child"),
		question("weather", "Climate"),
		question("loose_parts", "Inventory"),
		question("notes", "Record")
	]);
	assert.equal(
		removalRefusal(twoZoneSections, "child", () => true),
		`${reason} Remove the questions in the Climate and Inventory sections first.`
	);
});

test("removing the last zone question from an inventory form is refused; a form keeps its last question", () => {
	const zone = draft([question("weather", "Climate"), question("notes", "Record")]);
	assert.equal(
		removalRefusal(zone, "weather"),
		"Removing it would leave this form with no question about a zone, so it would become a form about play events and map packages could no longer use it for the Inventory round."
	);
	assert.equal(removalRefusal(zone, "notes"), null);

	const twoZone = draft([question("weather", "Climate"), question("loose_parts", "Inventory")]);
	assert.equal(removalRefusal(twoZone, "weather"), null, "another zone question keeps it an inventory form");
	assert.equal(removalRefusal(draft([question("weather", "Climate")]), "weather"), null, "nothing to compare");
	assert.equal(removalRefusal(zone, "missing"), null);
});

test("a copy that would not pass the form's checks is refused; problems the draft already has are not counted", () => {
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
	const refusedWide = pickVariable(draftContext(PLAY_FORM), wide, BY_ID);
	assert.equal(refusedWide.ok, false);
	assert.equal(refusedWide.ok ? null : refusedWide.kind, "checks");

	const backwards = variable(uuid(161), "Bounds1", {
		label: "Backwards range",
		exportColumn: "Backwards",
		kind: "number",
		min: 9,
		max: 3
	});
	assert.equal(pickVariable(draftContext(PLAY_FORM), backwards, BY_ID).ok, false);

	// The editor's own question check, passed in by the picker.
	const refusedByEditor = pickVariable(
		draftContext(PLAY_FORM),
		AGE1,
		BY_ID,
		() => "Give each option a different label."
	);
	assert.equal(refusedByEditor.ok ? null : refusedByEditor.kind, "checks");

	// A draft that already fails a check still takes a copy that adds no new problem.
	const broken = draft([
		...PLAY_FORM.questions,
		question("count", "Record", { kind: "number", extra: { min: 5, max: 1 } })
	]);
	assert.notDeepEqual(validateFormDefinition(toForm(broken)), []);
	assert.equal(pickVariable(draftContext(broken), AGE1, BY_ID).ok, true);
});
