import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import {
	AGE1,
	AGE2,
	draft,
	library,
	PLAY_TYPE,
	PROJECT_AGE1,
	question,
	SITE,
	sourceTag,
	variable
} from "./library-fixtures.mjs";
import { load } from "./support.mjs";

const { buildItems, planSave, tagsFromCreated } = await load("features/library/save-plan.ts");
const { tagQuestion } = await load("features/forms/raw.ts");
const { formDefinitionSchema, questionSchema } = await load("lib/forms/index.ts");

const OTHER_SITE = { id: uuid(701), code: "empty-site", name: "Empty test site" };
/** A UUID with letters in it, so a test that changes its case changes something. */
const lettered = n => uuid(n).replace("00000000", "abcdef00");
const ORGANIZATION = { level: "organization" };
const PROJECT = { level: "project" };
const AT_SITE = { level: "site", siteId: SITE.id };
const AT_OTHER_SITE = { level: "site", siteId: OTHER_SITE.id };

const yesNo = (label, column, more = {}) =>
	variable(
		more.id,
		more.code,
		{
			label,
			exportColumn: column,
			kind: "one",
			options: [
				{ code: "yes", label: "Yes" },
				{ code: "no", label: "No" }
			]
		},
		more
	);
const SWING = yesNo("Swings", "swing", { id: lettered(320), code: "Swing1", level: "project" });
const BENCH = yesNo("Benches", "bench", { id: uuid(420), code: "Bench1", level: "site", site: SITE.id });
const OTHER_BENCH = yesNo("Other benches", "other_bench", {
	id: uuid(421),
	code: "Bench2",
	level: "site",
	site: OTHER_SITE.id
});
const GONE = yesNo("Old question", "old", { id: uuid(399), code: "Old1", level: "project" });
const LIBRARY = library([PLAY_TYPE, SWING, BENCH, OTHER_BENCH], [SITE, OTHER_SITE]);

const tagged = (id, of, act = "Play") =>
	question(id, act, { kind: "one", label: of.settings.label, extra: { librarySource: sourceTag(of) } });
const choice = (id, extra = {}) => question(id, "Play", { kind: "one", label: `Ask ${id}`, extra });
const answered = id => ({ kind: "answered", question: id });
const all = (...of) => ({ kind: "all", of });
const yesNoSets = id => ({
	yes: { code: `${id}_yes`, exportColumn: id, label: "Yes", options: [{ code: "a", label: "A" }] },
	no: { code: `${id}_no`, exportColumn: id, label: "No", options: [{ code: "b", label: "B" }] }
});

const FORM = draft([
	{ ...tagged("Play_Type_1", PLAY_TYPE), options: PLAY_TYPE.settings.options },
	tagged("swing", SWING),
	tagged("bench", BENCH, "Setting"),
	tagged("other_bench", OTHER_BENCH, "Setting"),
	tagged("old", GONE),
	choice("parent_a"),
	choice("parent_b"),
	question("notes", "Record", { label: "Notes" }),
	choice("child_a", { dependsOn: { kind: "equals", question: "parent_a", option: "yes" } }),
	choice("child_b", { dependsOn: { kind: "equals", question: "parent_a", option: "no" } }),
	choice("linked_child", {
		dependsOn: all({ kind: "equals", question: "Play_Type_1", option: "physical" }, answered("swing"))
	}),
	choice("follows", {
		dependsOn: answered("Play_Type_1"),
		dynamicFrom: { question: "parent_a", sets: yesNoSets("follows") }
	}),
	choice("two", { dependsOn: all(answered("parent_a"), answered("parent_b")) }),
	choice("two_follows", {
		dependsOn: answered("parent_b"),
		dynamicFrom: { question: "parent_a", sets: yesNoSets("two_follows") }
	}),
	choice("mid", { dependsOn: answered("parent_b") }),
	choice("grand_child", { dependsOn: answered("mid") }),
	choice("mid_linked", { dependsOn: { kind: "equals", question: "swing", option: "yes" } }),
	choice("grand_linked", { dependsOn: answered("mid_linked") }),
	choice("on_site", { dependsOn: answered("bench") }),
	choice("on_project", { dependsOn: answered("swing") }),
	choice("on_universal", { dependsOn: answered("Play_Type_1") }),
	choice("two_sites", { dependsOn: all(answered("bench"), answered("other_bench")) }),
	choice("mixed", { dependsOn: all(answered("swing"), answered("bench")) }),
	choice("after_gone", { dependsOn: answered("old") })
]);
const byId = id => FORM.questions.find(entry => entry.id === id);
const plan = (id, destination = PROJECT, read = LIBRARY, raw = FORM) => planSave(raw, id, read, destination);
const FORM_INPUT = { code: "Child1", parentCode: "Parent1", group: "  Site specifics ", withRule: true };
const settingsOf = (id, more = {}) => ({
	label: `Ask ${id}`,
	exportColumn: id,
	kind: "one",
	source: "Added in Activity Maps — no workbook row",
	options: [
		{ code: "yes", label: "Yes" },
		{ code: "no", label: "No" }
	],
	...more
});

test("a question with no parent, or only linked ones, is saved on its own", () => {
	const notes = plan("notes");
	assert.equal(notes.kind, "plain");
	assert.deepEqual(buildItems(notes, FORM_INPUT), [
		{
			client_key: "question",
			level: "project",
			code: "Child1",
			group: "Site specifics",
			section: "Record",
			settings: {
				label: "Notes",
				exportColumn: "notes",
				kind: "text",
				source: "Added in Activity Maps — no workbook row"
			}
		}
	]);
	assert.equal(plan("on_universal", ORGANIZATION).kind, "plain");
});

test("a linked parent is named by its variable's lowercase UUID, never by its form ID", () => {
	const linked = plan("linked_child");
	assert.equal(linked.kind, "plain");
	const [item] = buildItems(linked, FORM_INPUT);
	assert.deepEqual(
		item.settings.dependsOn,
		all({ kind: "equals", question: PLAY_TYPE.id, option: "physical" }, answered(SWING.id))
	);
	// The form keeps its own question IDs.
	assert.deepEqual(byId("linked_child").dependsOn.of[1], answered("swing"));

	// A library that spells the UUID in capitals still links the tag, and the request spells it in lowercase.
	const shouted = library([PLAY_TYPE, { ...SWING, id: SWING.id.toUpperCase() }], [SITE]);
	const [loud] = buildItems(plan("linked_child", PROJECT, shouted), FORM_INPUT);
	assert.deepEqual(loud.settings.dependsOn.of[1], answered(SWING.id));
});

test("one unsaved parent is offered and saved first in the same request, named new:parent", () => {
	const offered = plan("child_a", AT_SITE);
	assert.equal(offered.kind, "parent");
	assert.equal(offered.parent, byId("parent_a"));
	assert.equal(offered.required, false);
	assert.deepEqual(buildItems(offered, { ...FORM_INPUT, parentCode: "ParentA" }), [
		{
			client_key: "parent",
			level: "site",
			site_id: SITE.id,
			code: "ParentA",
			group: "Site specifics",
			section: "Play",
			settings: settingsOf("parent_a")
		},
		{
			client_key: "question",
			level: "site",
			site_id: SITE.id,
			code: "Child1",
			group: "Site specifics",
			section: "Play",
			settings: settingsOf("child_a", { dependsOn: { kind: "equals", question: "new:parent", option: "yes" } })
		}
	]);
});

test("unticking the parent saves the question without its rule; the form's question keeps it", () => {
	const before = structuredClone(FORM);
	const offered = plan("child_a");
	const items = buildItems(offered, { ...FORM_INPUT, withRule: false });
	assert.deepEqual(items, [
		{
			client_key: "question",
			level: "project",
			code: "Child1",
			group: "Site specifics",
			section: "Play",
			settings: settingsOf("child_a")
		}
	]);
	assert.deepEqual(offered.question.dependsOn, { kind: "equals", question: "parent_a", option: "yes" });
	assert.deepEqual(FORM, before);
});

test("a parent the question's answers follow is always saved with it", () => {
	const follows = plan("follows");
	assert.equal(follows.kind, "parent");
	assert.equal(follows.parent, byId("parent_a"));
	assert.equal(follows.required, true);
	const items = buildItems(follows, { ...FORM_INPUT, withRule: false });
	assert.deepEqual(
		items.map(item => item.client_key),
		["parent", "question"]
	);
	const { settings } = items[1];
	assert.equal(settings.dynamicFrom.question, "new:parent");
	assert.deepEqual(
		Object.values(settings.dynamicFrom.sets).map(set => set.exportColumn),
		["follows", "follows"]
	);
	assert.deepEqual(settings.dependsOn, answered(PLAY_TYPE.id));
});

test("two children of one unsaved parent: the first saves it, the second then links to it", () => {
	assert.equal(plan("child_a").parent.id, "parent_a");
	assert.equal(plan("child_b").parent.id, "parent_a");

	const saved = plan("child_a");
	const parentId = uuid(330);
	const created = [
		{ client_key: "parent", variable: { id: parentId, level: "project", code: "ParentA", revision: 1 } },
		{ client_key: "question", variable: { id: uuid(331), level: "project", code: "ChildA", revision: 1 } }
	];
	const raw = tagsFromCreated(created, saved).reduce(
		(current, tag) => tagQuestion(current, tag.questionId, tag.source),
		FORM
	);
	const read = library([
		...LIBRARY.variables,
		yesNo("Ask parent_a", "parent_a", { id: parentId, code: "ParentA", level: "project", section: "Play" })
	]);
	const second = plan("child_b", PROJECT, read, raw);
	assert.equal(second.kind, "plain");
	const items = buildItems(second, { ...FORM_INPUT, code: "ChildB" });
	assert.equal(items.length, 1);
	assert.deepEqual(items[0].settings.dependsOn, { kind: "equals", question: parentId, option: "no" });
});

test("two unsaved parents: save one first, or this question without its rule", () => {
	const two = plan("two");
	assert.equal(two.kind, "first");
	assert.equal(two.first, byId("parent_a"));
	assert.equal(two.withoutRule, true);
	assert.equal(buildItems(two, FORM_INPUT), null);
	const [item, ...rest] = buildItems(two, { ...FORM_INPUT, withRule: false });
	assert.deepEqual(rest, []);
	assert.equal("dependsOn" in item.settings, false);

	// The message shown when the rule opens the question goes with the rule; it is kept while the rule is.
	const said = "Shown because of the play type.";
	const messaged = { ...two, question: { ...two.question, openedBy: said } };
	const [quiet] = buildItems(messaged, { ...FORM_INPUT, withRule: false });
	assert.equal("openedBy" in quiet.settings, false);
	const whole = { ...messaged, kind: "plain" };
	assert.equal(buildItems(whole, FORM_INPUT)[0].settings.openedBy, said);

	// Answers that follow an unsaved question cannot be saved without it, rule or no rule.
	const follows = plan("two_follows");
	assert.equal(follows.kind, "first");
	assert.equal(follows.first, byId("parent_b"));
	assert.equal(follows.withoutRule, false);
	assert.equal(buildItems(follows, FORM_INPUT), null);
	assert.equal(buildItems(follows, { ...FORM_INPUT, withRule: false }), null);
});

test("a parent that needs an unsaved question of its own is saved first; one with linked parents travels", () => {
	const deep = plan("grand_child");
	assert.equal(deep.kind, "first");
	assert.equal(deep.first, byId("mid"));
	assert.equal(deep.withoutRule, true);

	const travels = plan("grand_linked");
	assert.equal(travels.kind, "parent");
	assert.equal(travels.parent, byId("mid_linked"));
	const [parent, child] = buildItems(travels, FORM_INPUT);
	assert.deepEqual(parent.settings.dependsOn, { kind: "equals", question: SWING.id, option: "yes" });
	assert.deepEqual(child.settings.dependsOn, answered("new:parent"));
});

test("a linked parent on a lower level is refused, offering the highest level that suits it", () => {
	const project = plan("on_project", ORGANIZATION);
	assert.equal(project.kind, "lower");
	assert.equal(project.parent, byId("swing"));
	assert.equal(project.variable, SWING);
	assert.deepEqual(project.offer, { level: "project" });
	assert.equal(buildItems(project, FORM_INPUT), null);

	// Its own parent counts too when an unsaved parent travels with the question.
	const travelling = plan("grand_linked", ORGANIZATION);
	assert.equal(travelling.kind, "lower");
	assert.equal(travelling.parent, byId("swing"));
	assert.deepEqual(travelling.offer, { level: "project" });

	// With a Project and a Site parent, only the site suits both, and the sentence names the Site parent.
	const mixed = plan("mixed", ORGANIZATION);
	assert.equal(mixed.parent, byId("bench"));
	assert.equal(mixed.variable, BENCH);
	assert.deepEqual(mixed.offer, AT_SITE);
	// Parents on two sites suit no level at all.
	const split = plan("two_sites", PROJECT);
	assert.equal(split.kind, "lower");
	assert.equal(split.offer, null);
});

test("a Site parent keeps the question on its own site", () => {
	const same = plan("on_site", AT_SITE);
	assert.equal(same.kind, "plain");
	const [item] = buildItems(same, FORM_INPUT);
	assert.equal(item.site_id, SITE.id);
	assert.equal(item.level, "site");
	assert.deepEqual(item.settings.dependsOn, answered(BENCH.id));
	for (const destination of [PROJECT, ORGANIZATION, AT_OTHER_SITE]) {
		const refused = plan("on_site", destination);
		assert.equal(refused.kind, "lower", destination.level);
		assert.deepEqual(refused.offer, AT_SITE);
	}
	// No other level sends a site key at all, not even an empty one.
	for (const destination of [PROJECT, ORGANIZATION]) {
		const [own] = buildItems(plan("notes", destination), FORM_INPUT);
		assert.equal("site_id" in own, false);
		assert.equal(own.level, destination.level);
	}
});

test("a parent whose variable the library no longer lists counts as unsaved", () => {
	const gone = plan("after_gone");
	assert.equal(gone.kind, "parent");
	assert.equal(gone.parent, byId("old"));
	const [parent] = buildItems(gone, FORM_INPUT);
	assert.equal(parent.client_key, "parent");
	assert.equal("librarySource" in parent.settings, false);
});

test("without a library read a tagged parent is unchecked; untagged ones need no read", () => {
	const unread = plan("linked_child", PROJECT, null);
	assert.equal(unread.kind, "unchecked");
	assert.equal(buildItems(unread, FORM_INPUT), null);
	assert.equal(plan("child_a", PROJECT, null).kind, "parent");
	assert.equal(plan("notes", PROJECT, null).kind, "plain");
});

test("nothing is planned for a question the form lacks, or a rule naming one", () => {
	assert.equal(plan("nowhere"), null);
	const broken = draft([choice("lost", { dependsOn: answered("ghost") })]);
	assert.equal(plan("lost", PROJECT, LIBRARY, broken), null);
});

test("created rows become source tags by their request names only, whatever order they come back in", () => {
	const offered = plan("child_a", AT_SITE);
	const childId = lettered(341);
	const parentId = uuid(340);
	// The request sent the parent first; this response lists the question first.
	const created = [
		{ client_key: "question", variable: { id: childId.toUpperCase(), level: "site", code: "Child1", revision: 1 } },
		{ client_key: "stray", variable: { id: uuid(342), level: "site", code: "Stray1", revision: 1 } },
		{ client_key: "parent", variable: { id: parentId, level: "site", code: "Parent1", revision: 1 } }
	];
	const at = "2026-12-18T10:00:00.000Z";
	assert.deepEqual(tagsFromCreated(created, offered, at), [
		{
			questionId: "child_a",
			source: {
				variableId: childId,
				level: "site",
				code: "Child1",
				copiedRevision: 1,
				copiedAt: at,
				edited: false
			}
		},
		{
			questionId: "parent_a",
			source: {
				variableId: parentId,
				level: "site",
				code: "Parent1",
				copiedRevision: 1,
				copiedAt: at,
				edited: false
			}
		}
	]);
	// A plan that sent no parent ignores a parent row.
	assert.deepEqual(
		tagsFromCreated(created, plan("notes")).map(tag => tag.questionId),
		["notes"]
	);

	// The time it stamps by default is one the form's source tag accepts.
	const [tag] = tagsFromCreated(created, offered);
	assert.equal(questionSchema.safeParse({ ...byId("child_a"), librarySource: tag.source }).success, true);
	const raw = tagsFromCreated(created, offered).reduce(
		(current, { questionId, source }) => tagQuestion(current, questionId, source),
		FORM
	);
	assert.equal(formDefinitionSchema.safeParse(raw).success, true);
	assert.equal(raw.questions.find(entry => entry.id === "child_a").librarySource.variableId, childId);
});

/*
 * DB-23: the question, the parent saved with it and every library variable either needs, however indirectly,
 * are copied into a form together, so no two of them may share a data column. Zone1 (column "zone") is needed
 * by Shelter1 and Shade1; a form question's ID is its data column.
 */
const ZONE = yesNo("Zone", "zone", { id: uuid(350), code: "Zone1", level: "project" });
const SHELTER = variable(
	uuid(351),
	"Shelter1",
	{
		label: "Shelter",
		exportColumn: "shelter",
		kind: "one",
		options: [
			{ code: "yes", label: "Yes" },
			{ code: "no", label: "No" }
		],
		dependsOn: answered(ZONE.id)
	},
	{ level: "project" }
);
const SHADE = {
	...SHELTER,
	id: uuid(352),
	code: "Shade1",
	settings: { ...SHELTER.settings, label: "Shade", exportColumn: "shade" }
};
const COLUMNS = library([PLAY_TYPE, ZONE, SHELTER, SHADE, AGE1, AGE2, PROJECT_AGE1], [SITE]);
const columnPlan = (questions, id) => planSave(draft(questions), id, COLUMNS, PROJECT);
const SHELTER_COPY = { ...tagged("shelter", SHELTER), options: SHELTER.settings.options };
const REASON = "A variable and the variables it needs must each have their own data column.";

test("a question whose ID is the data column of a variable its rule needs is refused before sending", () => {
	const questions = [SHELTER_COPY, choice("zone", { dependsOn: answered("shelter") })];
	const clash = columnPlan(questions, "zone");
	assert.equal(clash.kind, "column");
	assert.equal(clash.column, "zone");
	assert.deepEqual(
		clash.holders.map(holder => [holder.kind, holder.name]),
		[
			["question", "this question"],
			["variable", "Zone1"]
		]
	);
	assert.equal(clash.holders[1].variable, ZONE);
	assert.equal(clash.reason, `This question and Zone1 would share the data column zone. ${REASON}`);
	// Only the rule brings Zone1 in, so the question may still be saved without it.
	assert.equal(clash.withoutRule, true);
	assert.equal(buildItems(clash, FORM_INPUT), null);
	const [item, ...rest] = buildItems(clash, { ...FORM_INPUT, withRule: false });
	assert.deepEqual(rest, []);
	assert.deepEqual(item.settings, settingsOf("zone"));
	// Only the question is tagged once it is saved.
	const created = [
		{ client_key: "question", variable: { id: uuid(359), level: "project", code: "Child1", revision: 1 } }
	];
	assert.deepEqual(
		tagsFromCreated(created, clash).map(tag => tag.questionId),
		["zone"]
	);

	// Data columns compare exactly, as the API compares them.
	const cased = columnPlan([SHELTER_COPY, choice("Zone", { dependsOn: answered("shelter") })], "Zone");
	assert.equal(cased.kind, "plain");
});

test("an unsaved parent whose ID is a needed variable's data column cannot travel; unticking it saves the question alone", () => {
	const parent = choice("zone", { dependsOn: answered("shelter") });
	const child = choice("child", { dependsOn: answered("zone") });
	const clash = columnPlan([SHELTER_COPY, parent, child], "child");
	assert.equal(clash.kind, "column");
	assert.deepEqual(
		clash.holders.map(holder => holder.kind),
		["parent", "variable"]
	);
	assert.equal(clash.holders[0].question, parent);
	assert.equal(clash.reason, `Ask zone and Zone1 would share the data column zone. ${REASON}`);
	assert.equal(clash.withoutRule, true);
	assert.equal(buildItems(clash, FORM_INPUT), null);
	assert.deepEqual(
		buildItems(clash, { ...FORM_INPUT, withRule: false }).map(item => [
			item.client_key,
			"dependsOn" in item.settings
		]),
		[["question", false]]
	);

	// When the question's answers follow that parent, it cannot be left behind, so nothing can be sent.
	const follows = choice("child", {
		dependsOn: answered("zone"),
		dynamicFrom: { question: "zone", sets: yesNoSets("child") }
	});
	const stuck = columnPlan([SHELTER_COPY, parent, follows], "child");
	assert.equal(stuck.kind, "column");
	assert.equal(stuck.withoutRule, false);
	assert.equal(buildItems(stuck, { ...FORM_INPUT, withRule: false }), null);
});

test("a clash the answer list brings cannot be cleared by leaving out the rule or saving a parent first", () => {
	const follows = choice("zone", { dynamicFrom: { question: "shelter", sets: yesNoSets("zone") } });
	const plain = columnPlan([SHELTER_COPY, follows], "zone");
	assert.equal(plain.kind, "column");
	assert.equal(plain.column, "zone");
	assert.equal(plain.withoutRule, false);
	assert.equal(buildItems(plain, { ...FORM_INPUT, withRule: false }), null);

	// Two unsaved parents would be a "first" plan, but saving without the rule still brings Zone1 in.
	const first = choice("zone", {
		dependsOn: all(answered("parent_a"), answered("parent_b")),
		dynamicFrom: { question: "shelter", sets: yesNoSets("zone") }
	});
	const blocked = columnPlan([SHELTER_COPY, choice("parent_a"), choice("parent_b"), first], "zone");
	assert.equal(blocked.kind, "column");
	assert.equal(blocked.withoutRule, false);
	assert.equal(buildItems(blocked, { ...FORM_INPUT, withRule: false }), null);

	// Without that clash the plan stays "first", and saves the question alone without its rule.
	const clear = choice("free", {
		dependsOn: all(answered("parent_a"), answered("parent_b")),
		dynamicFrom: { question: "shelter", sets: yesNoSets("free") }
	});
	const open = columnPlan([SHELTER_COPY, choice("parent_a"), choice("parent_b"), clear], "free");
	assert.equal(open.kind, "first");
	const [item] = buildItems(open, { ...FORM_INPUT, withRule: false });
	assert.equal(item.settings.dynamicFrom.question, SHELTER.id);
	assert.equal("dependsOn" in item.settings, false);
});

test("two needed variables on one data column clash, named apart by level when their codes repeat", () => {
	// Copies renamed in the form, so both fit in it, though Age1 and Age2 share the column Child_AgeRange.
	const questions = [
		{ ...tagged("age_a", AGE1), options: AGE1.settings.options },
		{ ...tagged("age_b", AGE2), options: AGE2.settings.options },
		choice("both", { dependsOn: all(answered("age_a"), answered("age_b")) })
	];
	const clash = columnPlan(questions, "both");
	assert.equal(clash.kind, "column");
	assert.equal(clash.column, "Child_AgeRange");
	assert.equal(clash.reason, `Age1 (Universal) and Age2 would share the data column Child_AgeRange. ${REASON}`);
	assert.equal(clash.withoutRule, true);

	// A variable a needed variable needs is named apart too: Project Age1 holds Project_Age.
	const local = yesNo("Local", "local", { id: uuid(353), code: "Local1", level: "project" });
	local.settings.dependsOn = answered(PROJECT_AGE1.id);
	const read = library([...COLUMNS.variables, local], [SITE]);
	const raw = draft([tagged("local", local), choice("Project_Age", { dependsOn: answered("local") })]);
	const named = planSave(raw, "Project_Age", read, PROJECT);
	assert.equal(named.reason, `This question and Age1 (Project) would share the data column Project_Age. ${REASON}`);
});

test("one ancestor two parents both need counts once, so it is no clash", () => {
	const questions = [
		SHELTER_COPY,
		{ ...tagged("shade", SHADE), options: SHADE.settings.options },
		choice("cover", { dependsOn: all(answered("shelter"), answered("shade")) })
	];
	const plain = columnPlan(questions, "cover");
	assert.equal(plain.kind, "plain");
	const [item] = buildItems(plain, FORM_INPUT);
	assert.deepEqual(item.settings.dependsOn, all(answered(SHELTER.id), answered(SHADE.id)));
});

test("a parent on a lower level is reported before a data column clash", () => {
	const questions = [SHELTER_COPY, choice("zone", { dependsOn: answered("shelter") })];
	const lower = planSave(draft(questions), "zone", COLUMNS, ORGANIZATION);
	assert.equal(lower.kind, "lower");
	assert.deepEqual(lower.offer, PROJECT);
});

test("a rule that loops back to the question plans nothing", () => {
	assert.equal(columnPlan([choice("self", { dependsOn: answered("self") })], "self"), null);
	const loop = [choice("back", { dependsOn: answered("ahead") }), choice("ahead", { dependsOn: answered("back") })];
	assert.equal(columnPlan(loop, "ahead"), null);
});
