import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import {
	AGE1,
	BY_ID,
	byIdOf,
	draft,
	FOLLOWS,
	NOW,
	PLAY_TYPE,
	PROJECT_AGE1,
	question,
	RULE,
	SITE,
	sourceTag,
	variable
} from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * The rules behind WEB-63's create and edit and WEB-66's "Save to library": the level rules (4.1, L10, C4), the
 * exact request bodies of the wire contract, the checks made before sending, the refusals in words, and which
 * parent a saved question may bring. No request is sent here.
 */

const {
	asRuleQuestions,
	blankDraft,
	createItem,
	draftOf,
	draftProblems,
	hasChanges,
	levelChoices,
	mayName,
	namingProblems,
	NEW_VARIABLE,
	preselected,
	replaceBody,
	ruleCandidates,
	saveRefusal,
	settingsOf,
	takenCodes
} = await load("features/library/authoring.ts");
const { adoptionCandidates, parentPlan, planSentence, saveItems, savedTag, tagQuestions } = await load(
	"features/library/save-to-library.ts"
);

const OTHER_SITE = { id: uuid(701), code: "north", name: "North Field" };
const ORG_VAR = variable(
	uuid(401),
	"OrgNote1",
	{ label: "Org note", exportColumn: "Org_Note", kind: "text" },
	{ level: "organization" }
);
const SITE_VAR = variable(
	uuid(402),
	"Bench1",
	{ label: "Benches", exportColumn: "Benches", kind: "one", options: [{ code: "yes", label: "Yes" }] },
	{ level: "site" }
);
const OTHER_SITE_VAR = variable(
	uuid(403),
	"Gate1",
	{ label: "Gate", exportColumn: "Gate", kind: "text" },
	{ level: "site", site: OTHER_SITE.id }
);

/* ── Levels ───────────────────────────────────────────────────────────────── */

test("a rule may name only the same level or a higher one, and a site only its own site", () => {
	const at = (level, site_id = null) => ({ level, site_id });
	assert.equal(mayName(at("universal"), AGE1), true);
	assert.equal(mayName(at("universal"), ORG_VAR), false);
	assert.equal(mayName(at("organization"), AGE1), true);
	assert.equal(mayName(at("organization"), PROJECT_AGE1), false);
	assert.equal(mayName(at("project"), ORG_VAR), true);
	assert.equal(mayName(at("project"), PROJECT_AGE1), true);
	assert.equal(mayName(at("project"), SITE_VAR), false);
	assert.equal(mayName(at("site", SITE.id), SITE_VAR), true);
	assert.equal(mayName(at("site", SITE.id), OTHER_SITE_VAR), false, "a sibling site");
	assert.equal(mayName(at("site", SITE.id), PROJECT_AGE1), true);
});

test("the rule editor offers allowed variables, never the variable itself or one that already needs it", () => {
	const all = [AGE1, PLAY_TYPE, RULE, FOLLOWS, PROJECT_AGE1, ORG_VAR, SITE_VAR, OTHER_SITE_VAR];
	const byId = byIdOf(all);
	const forRule = ruleCandidates({ id: RULE.id, level: "project" }, all, byId).map(each => each.code);
	assert.ok(forRule.includes("PlayType1"));
	assert.ok(!forRule.includes("Climb1"), "not itself");
	assert.ok(!forRule.includes("Bench1"), "not a site's variable from the project level");
	// PlayType1 may not name Climb1, whose rule already needs PlayType1: that would be a circle.
	const forParent = ruleCandidates({ id: PLAY_TYPE.id, level: "project" }, all, byId).map(each => each.code);
	assert.ok(!forParent.includes("Climb1"));
	assert.ok(!forParent.includes("PlaySub1"));
	// Universal first, then by code.
	assert.deepEqual(forRule.slice(0, 3), ["Age1", "PlaySub1", "PlayType1"]);
	const site = ruleCandidates({ id: NEW_VARIABLE, level: "site", site_id: SITE.id }, all, byId).map(
		each => each.code
	);
	assert.ok(site.includes("Bench1") && !site.includes("Gate1"));
	const [rows] = [asRuleQuestions([PLAY_TYPE])];
	assert.equal(rows[0].id, PLAY_TYPE.id, "the editor names variables by UUID");
	assert.equal(rows[0].label, "PlayType1 · Primary Play Type 1");
	assert.equal(rows[0].librarySource, undefined);
});

test("a draft's rule naming a lower level or a missing variable is named before sending", () => {
	const draft = { ...draftOf(RULE), level: "organization", siteId: null };
	assert.deepEqual(namingProblems(draftOf(RULE), BY_ID), []);
	assert.match(
		namingProblems(
			{ ...draft, question: { ...draft.question, dependsOn: { kind: "answered", question: PROJECT_AGE1.id } } },
			BY_ID
		)[0],
		/may name only variables on its own level or a higher one/
	);
	assert.match(
		namingProblems(
			{ ...draft, question: { ...draft.question, dependsOn: { kind: "answered", question: uuid(999) } } },
			BY_ID
		)[0],
		/no longer in the library/
	);
});

test("the levels offered for a new variable follow the roles, and the filter preselects one", () => {
	const sites = [SITE, OTHER_SITE];
	assert.deepEqual(
		levelChoices("project", { projectManager: true, orgManager: false }, sites).map(choice => choice.label),
		["Project", "Site · Fall Creek", "Site · North Field"]
	);
	assert.deepEqual(
		levelChoices("project", { projectManager: false, orgManager: true }, []).map(choice => choice.level),
		["project", "organization"]
	);
	assert.deepEqual(levelChoices("project", { projectManager: false, orgManager: false }, sites), []);
	assert.deepEqual(
		levelChoices("organization", { projectManager: false, orgManager: true }, sites).map(choice => choice.level),
		["organization"]
	);
	assert.deepEqual(levelChoices("organization", { projectManager: true, orgManager: false }, sites), []);
	const choices = levelChoices("project", { projectManager: true, orgManager: true }, sites);
	assert.equal(preselected(choices, `site-${OTHER_SITE.id}`).siteId, OTHER_SITE.id);
	assert.equal(preselected(choices, "universal").level, "project", "never Universal; the first offered instead");
	assert.equal(preselected([], "project"), null);
});

/* ── Drafts and bodies ────────────────────────────────────────────────────── */

test("a saved variable is edited under its UUID, its rule still naming variables by UUID", () => {
	const editing = draftOf(RULE);
	assert.equal(editing.question.id, RULE.id);
	assert.equal(editing.question.exportColumn, "Climb_Height");
	assert.deepEqual(editing.question.dependsOn, RULE.settings.dependsOn);
	assert.equal(editing.question.librarySource, undefined);
	assert.equal(hasChanges(editing, draftOf(RULE)), false);
	assert.equal(hasChanges(editing, { ...editing, group: "Other" }), true);
	assert.equal(hasChanges(editing, { ...editing, question: { ...editing.question, label: "Climbing" } }), true);
});

test("replace sends the whole variable without code, level or site; settings drop form-only and empty fields", () => {
	const editing = draftOf(RULE);
	const body = replaceBody({ ...editing, group: "  Play Type Details  " });
	assert.deepEqual(Object.keys(body).sort(), ["group", "section", "settings"]);
	assert.equal(body.group, "Play Type Details");
	for (const key of ["id", "code", "act", "librarySource"]) assert.equal(key in body.settings, false, key);
	assert.equal(body.settings.exportColumn, "Climb_Height");
	assert.deepEqual(body.settings.dependsOn, RULE.settings.dependsOn);
	assert.deepEqual(settingsOf({ ...editing.question, hint: "", options: [] }).hint, undefined);
	assert.equal("options" in settingsOf({ ...editing.question, options: [] }), false);
	assert.equal(settingsOf({ ...editing.question, label: "  Climbing  " }).label, "Climbing");
});

test("editing saved library variables keeps their historical source text", () => {
	for (const source of ["Added in Activity Maps — no workbook row", "Added in DECA Mark — no workbook row"]) {
		const draft = draftOf({ ...RULE, settings: { ...RULE.settings, source } });
		const body = replaceBody({ ...draft, question: { ...draft.question, label: "Climbing" } });
		assert.equal(body.settings.source, source);
	}
});

test("options that follow an earlier answer write to the variable's own data column, as typed now", () => {
	const editing = draftOf(FOLLOWS);
	const question = {
		...editing.question,
		exportColumn: " Play_Subtype_2 ",
		dynamicFrom: {
			question: PLAY_TYPE.id,
			sets: {
				physical: { code: "physical_kinds", exportColumn: "", label: "Physical", options: [] },
				imaginative: {
					code: "imaginative_kinds",
					exportColumn: "Old_Column",
					label: "Imaginative",
					options: []
				}
			}
		}
	};
	const settings = settingsOf(question);
	assert.equal(settings.exportColumn, "Play_Subtype_2");
	assert.deepEqual(
		Object.values(settings.dynamicFrom.sets).map(set => set.exportColumn),
		["Play_Subtype_2", "Play_Subtype_2"]
	);
	assert.equal(settings.dynamicFrom.question, PLAY_TYPE.id);
});

test("create sends one item per variable, with the site only for a Site variable, and rules may name new:<key>", () => {
	const fresh = { ...blankDraft({ level: "site", siteId: SITE.id }), code: " Bench2 ", group: "Setting" };
	const item = createItem(
		{ ...fresh, question: { ...fresh.question, label: "Benches again", exportColumn: "Benches_2" } },
		"child"
	);
	assert.deepEqual(Object.keys(item).sort(), [
		"client_key",
		"code",
		"group",
		"level",
		"section",
		"settings",
		"site_id"
	]);
	assert.equal(item.code, "Bench2");
	assert.equal(item.site_id, SITE.id);
	assert.equal(item.settings.source, "Added in Activity Mapper — no workbook row");
	const project = createItem({ ...fresh, level: "project", siteId: null }, "child");
	assert.equal("site_id" in project, false);
	const child = {
		...fresh,
		question: { ...fresh.question, dependsOn: { kind: "equals", question: "temp-parent", option: "yes" } }
	};
	assert.deepEqual(createItem(child, "child", new Map([["temp-parent", "new:parent"]])).settings.dependsOn, {
		kind: "equals",
		question: "new:parent",
		option: "yes"
	});
});

test("a draft is checked before sending: code, group, wording, data column, settings and the codes taken", () => {
	const fresh = blankDraft({ level: "project", siteId: null });
	const taken = takenCodes([PROJECT_AGE1, AGE1, SITE_VAR], { level: "project", siteId: null });
	assert.deepEqual([...taken], ["Age1"], "only this library's codes");
	const empty = draftProblems(fresh, { isNew: true, taken, byId: BY_ID });
	assert.deepEqual(Object.keys(empty).sort(), ["code", "column", "group", "label"]);
	const filled = {
		...fresh,
		code: "Age1",
		group: "Child",
		question: { ...fresh.question, label: "Age", exportColumn: "Age_Project" }
	};
	assert.match(
		draftProblems(filled, { isNew: true, taken, byId: BY_ID }).code,
		/already has a variable with the code Age1/
	);
	assert.equal(
		draftProblems({ ...filled, code: "1Age" }, { isNew: true, taken, byId: BY_ID }).code.startsWith(
			"Start with a letter"
		),
		true
	);
	assert.deepEqual(draftProblems({ ...filled, code: "Age9" }, { isNew: true, taken, byId: BY_ID }), {});
	assert.deepEqual(
		draftProblems({ ...filled, code: "" }, { isNew: false, taken, byId: BY_ID }),
		{},
		"the code is not edited after the first save"
	);
	assert.equal(
		draftProblems(
			{ ...filled, code: "Age9" },
			{ isNew: true, taken, byId: BY_ID, problemOf: () => "Add at least two options." }
		).settings,
		"Add at least two options."
	);
});

test("each library refusal says nothing was saved, why, and what it names", () => {
	const code = saveRefusal(
		{ code: "library_code_conflict", taken: { code: "Age1", level: "project", existing_variable_id: uuid(1) } },
		BY_ID
	);
	assert.equal(code.fields.code, "This library already has a variable with the code Age1.");
	assert.match(code.message, /^Nothing was saved\./);
	const conflict = saveRefusal(
		{
			code: "library_dependency_conflict",
			issues: [
				{
					kind: "option_missing",
					path: ["settings", "options"],
					variable_ids: [RULE.id],
					option_code: "physical"
				}
			],
			blockers: {
				variables: [
					{
						id: RULE.id,
						code: "Climb1",
						label: "Climbing height",
						level: "project",
						organization_id: null,
						project_id: null,
						site_id: null
					}
				],
				templates: []
			}
		},
		BY_ID
	);
	assert.match(conflict.message, /Climb1 needs the answer “physical”, which is no longer one of the options\./);
	assert.equal(conflict.variables.length, 1);
	const invalid = saveRefusal({ code: "library_invalid", issues: [{ kind: "reference_scope", path: [] }] }, BY_ID);
	assert.equal(
		invalid.message,
		"Nothing was saved. A display rule may name only variables on the same level or a higher one."
	);
	assert.equal(
		saveRefusal({ code: "library_invalid", issues: [] }, BY_ID).message.startsWith(
			"Nothing was saved. One of its settings"
		),
		true
	);
});

/* ── Save to library ──────────────────────────────────────────────────────── */

const PROJECT_LEVEL = { level: "project", siteId: null };
const playCopy = (more = {}) => ({
	...question("Play_Type_1", "Play", { label: "Primary Play Type 1", code: "PlayType1", kind: "one" }),
	options: PLAY_TYPE.settings.options,
	librarySource: sourceTag(PLAY_TYPE),
	...more
});
const ownParent = question("play_kind", "Play", { label: "Play kind", kind: "one" });
const ruled = (on, option = "yes") =>
	question("climb", "Child", { label: "Climbing", extra: { dependsOn: { kind: "equals", question: on, option } } });

test("a question without a rule is saved alone, as a variable whose data column is its ID", () => {
	const notes = question("notes", "Record", { label: "Notes", exportColumn: "notes_old" });
	const raw = draft([notes]);
	const plan = parentPlan(notes, raw, BY_ID, PROJECT_LEVEL);
	assert.deepEqual(plan, { kind: "standalone" });
	const items = saveItems(notes, plan, {
		target: PROJECT_LEVEL,
		group: "Site specifics",
		code: "Notes1",
		withParent: true
	});
	assert.equal(items.length, 1);
	assert.equal(items[0].client_key, "child");
	assert.equal(items[0].settings.exportColumn, "notes", "C1: the data column is the question's ID");
	assert.equal(items[0].section, "Record");
});

test("a rule on a library copy names that variable by UUID", () => {
	const child = ruled("Play_Type_1", "physical");
	const raw = draft([playCopy(), child]);
	const plan = parentPlan(child, raw, BY_ID, PROJECT_LEVEL);
	assert.equal(plan.kind, "ready");
	const [item] = saveItems(child, plan, { target: PROJECT_LEVEL, group: "Play", code: "Climb9", withParent: true });
	assert.deepEqual(item.settings.dependsOn, { kind: "equals", question: PLAY_TYPE.id, option: "physical" });
});

test("one unsaved parent can come along on the same level, saved first, named new:parent", () => {
	const child = ruled("play_kind");
	const raw = draft([ownParent, child]);
	const plan = parentPlan(child, raw, BY_ID, PROJECT_LEVEL);
	assert.equal(plan.kind, "with-parent");
	assert.equal(planSentence(plan, child), "Also save Play kind, which this question's display rule needs");
	const items = saveItems(child, plan, { target: PROJECT_LEVEL, group: "Play", code: "Climb9", withParent: true });
	assert.deepEqual(
		items.map(item => item.client_key),
		["parent", "child"]
	);
	assert.equal(items[0].code, "play_kind");
	assert.deepEqual(items[1].settings.dependsOn, { kind: "equals", question: "new:parent", option: "yes" });
	// Unticked: the question alone, without its rule.
	const alone = saveItems(child, plan, { target: PROJECT_LEVEL, group: "Play", code: "Climb9", withParent: false });
	assert.equal(alone.length, 1);
	assert.equal(alone[0].settings.dependsOn, undefined);
});

test("two unsaved parents, or a parent that needs another, ask for one to be saved first", () => {
	const second = question("weather", "Climate", { label: "Weather", kind: "one" });
	const child = question("climb", "Child", {
		label: "Climbing",
		extra: {
			dependsOn: {
				kind: "all",
				of: [
					{ kind: "equals", question: "play_kind", option: "yes" },
					{ kind: "equals", question: "weather", option: "yes" }
				]
			}
		}
	});
	const plan = parentPlan(child, draft([ownParent, second, child]), BY_ID, PROJECT_LEVEL);
	assert.equal(plan.kind, "parent-first");
	assert.equal(
		planSentence(plan, child),
		"Save Play kind to the library first, or save this question without its rule."
	);
	assert.equal(
		saveItems(child, plan, { target: PROJECT_LEVEL, group: "Play", code: "Climb9", withParent: true }),
		null
	);
	assert.equal(
		saveItems(child, plan, { target: PROJECT_LEVEL, group: "Play", code: "Climb9", withParent: false }).length,
		1
	);

	const chained = { ...ownParent, dependsOn: { kind: "answered", question: "weather" } };
	assert.equal(
		parentPlan(ruled("play_kind"), draft([second, chained, ruled("play_kind")]), BY_ID, PROJECT_LEVEL).kind,
		"parent-first"
	);
});

test("a parent on a lower level is refused, offering that level instead", () => {
	const siteCopy = {
		...question("Benches", "Setting", { label: "Benches", kind: "one" }),
		librarySource: sourceTag(SITE_VAR)
	};
	const child = ruled("Benches");
	const byId = byIdOf([SITE_VAR, PROJECT_AGE1]);
	const plan = parentPlan(child, draft([siteCopy, child]), byId, PROJECT_LEVEL);
	assert.equal(plan.kind, "lower-level");
	assert.equal(plan.level, "site");
	assert.equal(plan.siteId, SITE.id);
	assert.match(planSentence(plan, child), /Save it to the Site library instead\./);
	assert.equal(
		saveItems(child, plan, { target: PROJECT_LEVEL, group: "x", code: "Climb9", withParent: false }),
		null
	);
	// To Organization, a Project parent is also lower.
	const projectCopy = {
		...question("Project_Age", "Child", { label: "Age", kind: "one" }),
		librarySource: sourceTag(PROJECT_AGE1)
	};
	const toOrg = parentPlan(ruled("Project_Age", "young"), draft([projectCopy, ruled("Project_Age", "young")]), byId, {
		level: "organization",
		siteId: null
	});
	assert.equal(toOrg.kind, "lower-level");
	assert.equal(toOrg.level, "project");
});

test("a library parent that lost an answer the rule needs is caught before sending", () => {
	const child = ruled("Play_Type_1", "running");
	const plan = parentPlan(child, draft([playCopy(), child]), BY_ID, PROJECT_LEVEL);
	assert.equal(plan.kind, "parent-differs");
	assert.equal(plan.answer, "running");
});

test("a rule on a text or date parent is not checked against options it does not have", () => {
	const notes = variable(
		uuid(460),
		"Notes9",
		{ label: "Notes", exportColumn: "Notes_9", kind: "text" },
		{ level: "project" }
	);
	const notesCopy = { ...question("Notes_9", "Record", { label: "Notes" }), librarySource: sourceTag(notes) };
	const child = ruled("Notes_9", "yes");
	const plan = parentPlan(child, draft([notesCopy, child]), byIdOf([notes]), PROJECT_LEVEL);
	assert.equal(plan.kind, "ready");
	assert.deepEqual(
		saveItems(child, plan, { target: PROJECT_LEVEL, group: "Record", code: "Climb9", withParent: true })[0].settings
			.dependsOn,
		{
			kind: "equals",
			question: notes.id,
			option: "yes"
		}
	);
});

test("a saved question's new tag names the new variable, unedited; a lost reply offers only matching codes to inspect", () => {
	const created = {
		...variable(uuid(450), "Notes1", { label: "Notes", exportColumn: "notes", kind: "text" }, { level: "project" }),
		revision: 1
	};
	assert.deepEqual(savedTag(created, "2026-12-17T15:00:00Z"), {
		variableId: created.id,
		level: "project",
		code: "Notes1",
		copiedRevision: 1,
		copiedAt: "2026-12-17T15:00:00Z",
		edited: false
	});
	const candidates = adoptionCandidates(
		[created, AGE1, { ...created, id: uuid(451), level: "site", site_id: SITE.id }],
		PROJECT_LEVEL,
		["Notes1", " Age1 "]
	);
	assert.deepEqual(
		candidates.map(each => each.id),
		[created.id],
		"same level and code only; Universal Age1 is another library"
	);
});

test("tagging puts each new source tag on its question and leaves the rest of the draft as it was", () => {
	const notes = question("notes", "Record", { label: "Notes" });
	const kind = question("play_kind", "Play", { label: "Play kind", kind: "one" });
	const raw = draft([kind, notes]);
	const tag = {
		variableId: uuid(470),
		level: "project",
		code: "PlayKind1",
		copiedRevision: 1,
		copiedAt: NOW,
		edited: false
	};
	const tagged = tagQuestions(raw, new Map([["play_kind", tag]]));
	assert.deepEqual(tagged.questions[0], { ...kind, librarySource: tag });
	assert.equal(tagged.questions[1], notes);
	assert.equal(raw.questions[0].librarySource, undefined, "the draft given is not changed");
});
