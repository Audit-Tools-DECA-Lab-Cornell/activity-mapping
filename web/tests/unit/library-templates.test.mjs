import assert from "node:assert/strict";
import test from "node:test";

import { PROJECT, uuid } from "./fixtures.mjs";
import {
	AGE1,
	AGE2,
	BY_ID,
	byIdOf,
	entry,
	FOLLOWS,
	NOW,
	ORG,
	PLAY_TYPE,
	PROJECT_AGE1,
	RULE,
	SHADE,
	variable
} from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * WEB-68 to WEB-70's pure rules (LIBRARY-UI.md section 6, contract "Templates"): the list order and groups, the
 * addresses, a template's variables copied as a form started now would hold them, the editor's add, move and
 * remove, the API's rules checked before sending, a refused save in words, and the library panel worded for a
 * template, which keeps no round of its own content.
 */
const template = await load("features/library/template.ts");
const panel = await load("features/library/panel.ts");
const pick = await load("features/library/pick.ts");

const ORG_NOTE = variable(
	uuid(410),
	"OrgNote1",
	{ label: "Organization notes", exportColumn: "Org_Notes", kind: "text" },
	{ level: "organization", section: "Record", group: "Records" }
);
const OBSERVER = variable(
	uuid(411),
	"Obs1",
	{ label: "Observer initials", exportColumn: "Observer", kind: "text", role: "observer" },
	{ level: "organization", section: "Record", group: "Records" }
);
const OBSERVER_TOO = variable(
	uuid(412),
	"Obs2",
	{ label: "Observer code", exportColumn: "Observer_Code", kind: "text", role: "observer" },
	{ level: "organization", section: "Record", group: "Records" }
);
const ALL = byIdOf([...BY_ID.values(), ORG_NOTE, OBSERVER, OBSERVER_TOO]);

const summary = (n, more = {}) => ({
	id: uuid(n),
	level: "organization",
	organization_id: ORG,
	name: `Template ${n}`,
	description: "",
	round: "standard",
	variable_count: 3,
	revision: 1,
	etag: `"library-template:${uuid(n)}:1"`,
	...more
});

test("a template list or detail is read whole, and anything else is a failed read", () => {
	assert.equal(template.templateListSchema.safeParse([summary(1)]).success, true);
	const noRound = summary(1);
	delete noRound.round;
	assert.equal(template.templateListSchema.safeParse([noRound]).success, false);
	assert.equal(template.templateListSchema.safeParse([summary(1, { round: "reliability" })]).success, false);
	const detail = template.templateDetailSchema.safeParse({
		...summary(2),
		variable_ids: [PLAY_TYPE.id, RULE.id],
		created_at: NOW,
		updated_at: NOW
	});
	assert.equal(detail.success, true);
	assert.deepEqual(detail.data.variable_ids, [PLAY_TYPE.id, RULE.id]);
	assert.equal(template.templateDetailSchema.safeParse({ ...summary(2), variable_ids: ["Age1"] }).success, false);
});

test("a template ETag is one strong quoted value for a template, never a variable's", () => {
	assert.equal(template.isTemplateEtag(`"library-template:${uuid(5)}:3"`), true);
	assert.equal(template.isTemplateEtag(`"library-variable:${uuid(5)}:3"`), false);
	assert.equal(template.isTemplateEtag(`W/"library-template:${uuid(5)}:3"`), false);
	assert.equal(template.isTemplateEtag(`library-template:${uuid(5)}:3`), false);
	assert.equal(template.isTemplateEtag(`"library-template:${uuid(5)}:0"`), false);
});

test("lists run Behaviour before Inventory and Conditions, Universal before the organization's, then by name", () => {
	const list = [
		summary(1, { name: "Zone counts", round: "inventory" }),
		summary(2, { name: "beta", level: "organization" }),
		summary(3, { name: "Alpha", level: "organization" }),
		summary(4, { name: "Standard Short Form", level: "universal", organization_id: null }),
		summary(5, { name: "Loose Parts", round: "inventory", level: "universal", organization_id: null })
	];
	assert.deepEqual(
		template.sortedTemplates(list).map(entry => entry.name),
		["Standard Short Form", "Alpha", "beta", "Loose Parts", "Zone counts"]
	);
	const groups = template.templateGroups(list);
	assert.deepEqual(
		groups.map(group => [group.label, group.templates.map(entry => entry.name)]),
		[
			["Behaviour", ["Standard Short Form", "Alpha", "beta"]],
			["Inventory and Conditions", ["Loose Parts", "Zone counts"]]
		]
	);
	assert.deepEqual(
		template.templateGroups([summary(9)]).map(group => group.round),
		["standard"],
		"an empty round is left out"
	);
	assert.deepEqual(template.templateGroups([]), []);
	assert.equal(template.templateSummaryText(summary(1, { variable_count: 1 })), "1 variable · Behaviour");
});

test("a template's addresses: the Form templates view, its page, New template and Start a form", () => {
	const projectPlace = { scope: "project", org: "deca", project: "fall-study" };
	const orgPlace = { scope: "organization", org: "deca" };
	assert.equal(template.templatesHref(projectPlace), "/o/deca/p/fall-study/library/templates");
	assert.equal(template.templatesHref(orgPlace), "/o/deca/library/templates");
	assert.equal(template.templatePageHref(orgPlace, uuid(7)), `/o/deca/library/templates/${uuid(7)}`);
	assert.equal(template.newTemplateHref("deca"), "/o/deca/library/templates/new");
	assert.equal(
		template.startFormHref("deca", "fall-study", uuid(7)),
		`/o/deca/p/fall-study/forms?template=${uuid(7)}`
	);
});

test("copies keep the template's order, take the data column as ID, and point rules at the parent's data column", () => {
	const { raw, missing } = template.templateCopies([PLAY_TYPE.id, RULE.id, FOLLOWS.id], BY_ID, "Play study");
	assert.deepEqual(missing, []);
	assert.equal(raw.title, "Play study");
	assert.deepEqual(
		raw.questions.map(question => question.id),
		["Play_Type_1", "Climb_Height", "Play_Subtype"]
	);
	assert.deepEqual(
		raw.questions.map(question => question.code),
		["PlayType1", "Climb1", "PlaySub1"]
	);
	assert.equal(raw.questions[1].dependsOn.question, "Play_Type_1");
	assert.equal(raw.questions[2].dynamicFrom.question, "Play_Type_1");
	assert.equal(raw.questions[1].librarySource.variableId, RULE.id);
	assert.equal(raw.questions[1].act, "Child", "each copy keeps its Form section; the order is the template's");
});

test("a reference the library does not list is named, and a copy whose parent is missing keeps no rule", () => {
	const gone = uuid(999);
	const { raw, missing } = template.templateCopies([RULE.id, gone], BY_ID);
	assert.deepEqual(missing, [gone]);
	assert.deepEqual(
		raw.questions.map(question => question.id),
		["Climb_Height"]
	);
	assert.equal(raw.questions[0].dependsOn, undefined);
	assert.equal(raw.questions[0].openedBy, undefined);
	const options = template.templateCopies([FOLLOWS.id], BY_ID).raw.questions[0];
	assert.equal(options.dynamicFrom, undefined);
	assert.deepEqual(
		options.options.map(option => option.code),
		["run"],
		"options that followed a missing parent are all shown"
	);
});

test("added variables join the end, parents first, and what is listed keeps its place", () => {
	const draft = pick.draftContext(template.templateCopies([AGE1.id], BY_ID).raw, { keepsRound: false });
	const selection = panel.selectionOf(draft, [RULE], BY_ID, () => null, NOW);
	assert.equal(selection.ok, true);
	const next = template.appendPicked([AGE1.id], selection.questions);
	assert.deepEqual(next, [AGE1.id, PLAY_TYPE.id, RULE.id]);
	assert.deepEqual(template.appendPicked(next, selection.questions), next, "nothing listed twice");
});

test("a parent two ticked variables need is added once, before both", () => {
	const draft = pick.draftContext(template.templateCopies([], BY_ID).raw, { keepsRound: false });
	const selection = panel.selectionOf(draft, [RULE, FOLLOWS], BY_ID, () => null, NOW);
	assert.equal(selection.ok, true);
	const ids = template.appendPicked([], selection.questions);
	assert.equal(ids.length, 3);
	assert.equal(ids.filter(id => id === PLAY_TYPE.id).length, 1);
	assert.equal(ids[0], PLAY_TYPE.id);
	assert.deepEqual(template.templateProblems(ids, BY_ID), []);
});

test("a template keeps no round of its own content: a play variable may join a zone-only list", () => {
	const raw = template.templateCopies([SHADE.id], BY_ID).raw;
	const form = pick.pickVariables(pick.draftContext(raw), [AGE1], BY_ID);
	assert.equal(form.ok, false);
	assert.equal(form.kind, "round", "a form keeps its round");
	const list = pick.pickVariables(pick.draftContext(raw, { keepsRound: false }), [AGE1], BY_ID);
	assert.equal(list.ok, true);
});

test("moving a variable above the one its rule needs is refused with the question list's sentence", () => {
	const ids = [PLAY_TYPE.id, RULE.id, AGE1.id];
	const refused = template.moveInTemplate(ids, RULE.id, 0, BY_ID);
	assert.equal(refused.ok, false);
	assert.equal(refused.problem, "Keep “Climbing height” after “Primary Play Type 1” because it uses that answer.");
	const parentDown = template.moveInTemplate(ids, PLAY_TYPE.id, 2, BY_ID);
	assert.equal(parentDown.ok, false);
	const free = template.moveInTemplate(ids, AGE1.id, 0, BY_ID);
	assert.deepEqual(free, { ok: true, ids: [AGE1.id, PLAY_TYPE.id, RULE.id] });
	assert.equal(template.moveInTemplate(ids, AGE1.id, 7, BY_ID).ok, false);
});

test("removing a variable another listed one needs is refused; anything else is removed", () => {
	const ids = [PLAY_TYPE.id, RULE.id];
	const refused = template.removeFromTemplate(ids, PLAY_TYPE.id, BY_ID);
	assert.deepEqual(refused, {
		ok: false,
		problem: "“Climbing height” uses this variable's answer. Remove Climb1 first."
	});
	assert.deepEqual(template.removeFromTemplate(ids, RULE.id, BY_ID), { ok: true, ids: [PLAY_TYPE.id] });
});

test("the API's rules are checked before sending, each at its position", () => {
	const sentences = ids => template.templateProblems(ids, ALL).map(problem => [problem.index, problem.sentence]);
	assert.deepEqual(sentences([AGE1.id, PLAY_TYPE.id, RULE.id, ORG_NOTE.id]), []);
	assert.deepEqual(sentences([AGE1.id, AGE2.id]), [
		[1, "Age2 uses the same data column as Age1. Remove one of them."]
	]);
	assert.deepEqual(sentences([RULE.id]), [
		[0, "Climb1 needs PlayType1, which this template does not list. Add PlayType1, or remove Climb1."]
	]);
	assert.deepEqual(sentences([RULE.id, PLAY_TYPE.id]), [
		[0, "Keep Climb1 after PlayType1 because it uses that answer."]
	]);
	assert.match(sentences([PROJECT_AGE1.id])[0][1], /Universal and Organization variables only/);
	assert.match(sentences([uuid(999)])[0][1], /not in the organization's library/);
	assert.deepEqual(sentences([AGE1.id, AGE1.id]), [[1, "Age1 is listed twice. Remove one of them."]]);
	assert.deepEqual(sentences([OBSERVER.id, OBSERVER_TOO.id]), [
		[1, "Obs2 records who observed, as Obs1 does. A form has one question for that."]
	]);
});

test("the name, description and number of variables are checked before sending", () => {
	assert.deepEqual(template.templateFieldProblems({ name: "Short form", description: "", count: 2 }), {});
	assert.match(template.templateFieldProblems({ name: "   ", description: "", count: 1 }).name, /Enter a name/);
	assert.match(template.templateFieldProblems({ name: "x".repeat(201), description: "", count: 1 }).name, /200/);
	assert.match(
		template.templateFieldProblems({ name: "A", description: "x".repeat(1001), count: 1 }).description,
		/1000/
	);
	assert.match(template.templateFieldProblems({ name: "A", description: "", count: 0 }).variables, /at least one/);
	assert.match(template.templateFieldProblems({ name: "A", description: "", count: 302 }).variables, /Remove 2/);
});

test("a refused save names the variable at each position it points at", () => {
	const ids = [RULE.id, AGE2.id];
	assert.deepEqual(
		template.templateIssueSentences(
			[
				{ kind: "parent_order", path: ["variable_ids", 0] },
				{ kind: "duplicate_column", path: ["variable_ids", 1], data_column: "Child_AgeRange" },
				{ kind: "duplicate_column", path: ["variable_ids", 1], data_column: "Child_AgeRange" },
				{ kind: "reference_scope", path: ["variable_ids", 1] },
				{ kind: "invalid_settings", path: [] },
				{ kind: "invalid_settings", path: ["variable_ids"] }
			],
			ids,
			BY_ID
		),
		[
			"Climb1 comes before a variable its display rule needs.",
			"Age2 uses the data column Child_AgeRange, as another variable in this template does.",
			"Age2 belongs to a project or a site. A template lists Universal and Organization variables only.",
			"Check the name, the description and the round.",
			"These variables do not make a form that passes the form checks together."
		]
	);
	assert.deepEqual(
		template.templateIssueSentences(
			[{ kind: "reference_unavailable", path: ["variable_ids", 0] }],
			[uuid(998)],
			BY_ID
		),
		["A variable is not in this organization's library any more, or you can no longer open it."]
	);
});

test("the library panel words a template's rows and footer for a template", () => {
	assert.equal(panel.addLabel(2, "template"), "Add 2 variables");
	assert.equal(panel.addLabel(1, "template"), "Add 1 variable");
	assert.equal(panel.addLabel(0, "template"), "Add variables");
	assert.equal(panel.addLabel(2), "Add 2 questions", "a form's footer is unchanged");
	const raw = template.templateCopies([AGE1.id], BY_ID).raw;
	const draft = pick.draftContext(raw, { keepsRound: false });
	const wording = { removable: () => true, sites: [], target: "template" };
	const entries = [entry(AGE1), entry(AGE2), entry(PLAY_TYPE)];
	const alone = panel.alonePicks(draft, [AGE1, AGE2, PLAY_TYPE], BY_ID, () => null);
	const states = panel.rowStates(draft, entries, alone, new Set(), BY_ID, () => null, wording);
	assert.equal(states.get(AGE1.id).kind, "in-form");
	assert.deepEqual(states.get(AGE2.id), {
		kind: "blocked",
		reason: "Uses the same data column as Age1 in this template. Remove Age1 first."
	});
	assert.equal(states.get(PLAY_TYPE.id).kind, "available");
	const refusal = { kind: "missing-parent", reason: "A required variable is unavailable in this project's library." };
	assert.match(panel.refusalSentence(refusal, RULE, raw, BY_ID, [], wording), /organization's library/);
	assert.match(panel.refusalSentence(refusal, RULE, raw, BY_ID, []), /project's library/);
	void PROJECT;
});
