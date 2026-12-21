import assert from "node:assert/strict";
import test from "node:test";

import { PROJECT, uuid } from "./fixtures.mjs";
import { AGE1, BY_ID, byIdOf, FOLLOWS, ORG, PLAY_TYPE, RULE, SITE, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * WEB-63, the variable page and its delete (LIBRARY-UI.md 4.3, contract "Endpoints" and "Typed refusals"):
 * the ETag the page sends back, the library's refusals as the shared `ApiError` reads them, and the page's
 * words, links and one-question preview.
 */

const { parseApiError } = await load("lib/api/errors.ts");
const { libraryRefusalOf, namedBlockers } = await load("features/library/refusals.ts");
const {
	askedFirst,
	deleteBlock,
	editAccess,
	isVariableEtag,
	libraryHref,
	linkLevel,
	opensHere,
	previewDefinition,
	rulesFirst,
	templatesHeading,
	UNIVERSAL_READ_ONLY,
	usageHeading,
	variablePageHref,
	versionHref
} = await load("features/library/variable.ts");

const PROJECT_PLACE = { scope: "project", org: "deca", project: "fall-study" };
const ORG_PLACE = { scope: "organization", org: "deca" };
const ETAG = `"library-variable:${AGE1.id}:3"`;

test("only one strong library ETag as the contract spells it is sent back", () => {
	assert.equal(isVariableEtag(ETAG), true);
	assert.equal(isVariableEtag(`"library-variable:${AGE1.id}:9007199254740991"`), true);
	for (const refused of [
		`W/${ETAG}`,
		"*",
		`${ETAG}, ${ETAG}`,
		`library-variable:${AGE1.id}:3`,
		`"library-variable:3F0C1A52-6A55-4A37-9D57-1C5C7C2F9A10:3"`,
		`"library-variable:${AGE1.id}:0"`,
		`"library-template:${AGE1.id}:3"`,
		`"form-draft:${AGE1.id}:3"`,
		""
	])
		assert.equal(isVariableEtag(refused), false, refused);
});

/* ── Refusals ─────────────────────────────────────────────────────────────── */

const LINK = {
	id: RULE.id,
	code: "Climb1",
	label: "Climbing height",
	level: "project",
	organization_id: ORG,
	project_id: PROJECT,
	site_id: null
};
const TEMPLATE = { id: uuid(500), name: "Standard Short Form", level: "universal", organization_id: null };
const refusal = (status, code, details) =>
	libraryRefusalOf(parseApiError(status, { error: { code, message: "Server words, never shown.", details } }));

test("a delete blocked by its dependents names every template and variable the answer names", () => {
	const named = refusal(409, "library_in_use", { variables: [LINK], templates: [TEMPLATE] });
	assert.deepEqual(named, { code: "library_in_use", blockers: { variables: [LINK], templates: [TEMPLATE] } });
	assert.deepEqual(namedBlockers(named.blockers), { variables: [LINK], templates: [TEMPLATE] });
});

test("blockers that cannot be read, or name nothing, are never taken to mean nothing stands in the way", () => {
	const missing = refusal(409, "library_in_use", undefined);
	assert.deepEqual(missing, { code: "library_in_use", blockers: null });
	assert.equal(namedBlockers(missing.blockers), null);
	const malformed = refusal(409, "library_in_use", { variables: [{ id: "not a uuid" }], templates: [] });
	assert.equal(malformed.blockers, null);
	const empty = refusal(409, "library_in_use", { variables: [], templates: [] });
	assert.deepEqual(empty.blockers, { variables: [], templates: [] });
	assert.equal(namedBlockers(empty.blockers), null, "an empty list names nothing");
});

test("each library code keeps its own details, and nothing else is taken for one", () => {
	const issue = {
		kind: "option_missing",
		path: ["settings", "options", 1],
		variable_ids: [RULE.id],
		option_code: "run"
	};
	assert.deepEqual(
		refusal(409, "library_dependency_conflict", { issues: [issue], variables: [LINK], templates: [] }),
		{ code: "library_dependency_conflict", issues: [issue], blockers: { variables: [LINK], templates: [] } }
	);
	assert.deepEqual(refusal(422, "library_invalid", { issues: [issue] }), {
		code: "library_invalid",
		issues: [issue]
	});
	const taken = { code: "Age1", level: "project", existing_variable_id: uuid(301) };
	assert.deepEqual(refusal(409, "library_code_conflict", taken), { code: "library_code_conflict", taken });
	assert.deepEqual(refusal(409, "library_code_conflict", { code: "Age1" }), {
		code: "library_code_conflict",
		taken: null
	});
	assert.equal(refusal(412, "revision_conflict", {}), null);
	assert.equal(libraryRefusalOf(parseApiError(409, "<html>Bad gateway</html>")), null);
});

/* ── The page ─────────────────────────────────────────────────────────────── */

test("the page's addresses stay in the place it was opened from", () => {
	assert.equal(libraryHref(PROJECT_PLACE), "/o/deca/p/fall-study/library");
	assert.equal(libraryHref(ORG_PLACE), "/o/deca/library");
	assert.equal(variablePageHref(PROJECT_PLACE, AGE1.id), `/o/deca/p/fall-study/library/variables/${AGE1.id}`);
	assert.equal(variablePageHref(ORG_PLACE, AGE1.id), `/o/deca/library/variables/${AGE1.id}`);
	const form = { organization_slug: "deca", project_code: "fall-study" };
	assert.equal(versionHref(form, { version_code: "play-v3" }), "/o/deca/p/fall-study/forms/versions/play-v3");
});

test("usage names its scope, and counts forms rather than versions", () => {
	assert.equal(usageHeading("project", 0), "No form in this project uses it");
	assert.equal(usageHeading("project", 1), "Used in 1 form in this project");
	assert.equal(usageHeading("organization", 3), "Used in 3 forms in this organization");
	assert.equal(templatesHeading(0), "No form template lists it");
	assert.equal(templatesHeading(2), "Listed in 2 form templates");
});

test("Universal is read-only for everyone; otherwise the library's own answer decides, with the reason", () => {
	assert.deepEqual(editAccess({ level: "universal" }, { can_edit: true }), {
		kind: "read-only",
		reason: UNIVERSAL_READ_ONLY
	});
	assert.deepEqual(editAccess({ level: "project" }, { can_edit: true }), { kind: "edit" });
	assert.equal(editAccess({ level: "organization" }, { can_edit: false }).kind, "read-only");
	assert.match(editAccess({ level: "organization" }, { can_edit: false }).reason, /owners and admins/);
	assert.match(editAccess({ level: "site" }, { can_edit: false }).reason, /managers/);
});

test("a delete is blocked by any template or rule that needs the variable, and the dialog names them", () => {
	assert.equal(deleteBlock({ templates: [], variables: [] }), null);
	assert.ok(deleteBlock({ templates: [TEMPLATE], variables: [] }));
	assert.ok(deleteBlock({ templates: [], variables: [LINK] }));
	assert.equal(rulesFirst([LINK]), "Climb1's display rule needs this variable. Change that rule first.");
	assert.equal(
		rulesFirst([LINK, { ...LINK, code: "PlaySub1" }]),
		"These variables' display rules need this variable. Change those rules first."
	);
});

test("a linked variable opens here only when this place can open it", () => {
	const own = { level: "project", project_id: PROJECT };
	const other = { level: "site", project_id: uuid(999) };
	assert.equal(opensHere(PROJECT_PLACE, PROJECT, { level: "universal", project_id: null }), true);
	assert.equal(opensHere(PROJECT_PLACE, PROJECT, own), true);
	assert.equal(opensHere(PROJECT_PLACE, PROJECT, other), false, "another project's variable");
	assert.equal(opensHere(ORG_PLACE, null, { level: "organization", project_id: null }), true);
	assert.equal(opensHere(ORG_PLACE, null, own), false, "a project's variable from the organization's page");
	assert.equal(linkLevel({ level: "site", site_id: SITE.id }, [SITE]), "Site · Fall Creek");
	assert.equal(linkLevel({ level: "site", site_id: uuid(1) }, [SITE]), "Site");
});

/* ── The preview ──────────────────────────────────────────────────────────── */

test("a standalone variable previews as one question, copied as a form would copy it", () => {
	const preview = previewDefinition(AGE1, BY_ID);
	assert.deepEqual(
		preview.raw.questions.map(question => question.id),
		["Child_AgeRange"]
	);
	assert.equal(preview.focusId, "Child_AgeRange");
	assert.equal(preview.raw.questions[0].code, "Age1");
	assert.equal(preview.raw.questions[0].librarySource, undefined, "the preview is not a saved copy");
	assert.deepEqual(preview.before, []);
	assert.deepEqual(preview.missing, []);
});

test("a display rule's parent is asked first, and the rule names the parent's question", () => {
	const preview = previewDefinition(RULE, BY_ID);
	assert.deepEqual(
		preview.raw.questions.map(question => question.id),
		["Play_Type_1", "Climb_Height"]
	);
	assert.deepEqual(preview.raw.questions[1].dependsOn, {
		kind: "equals",
		question: "Play_Type_1",
		option: "physical"
	});
	assert.deepEqual(
		preview.before.map(item => item.code),
		["PlayType1"]
	);
	assert.equal(askedFirst(preview.before), "Observers answer PlayType1 first, because this question depends on it.");
});

test("parents two levels up come first, each once", () => {
	const deeper = variable(
		uuid(132),
		"Climb2",
		{
			label: "Climbing again",
			exportColumn: "Climb_Again",
			kind: "text",
			dependsOn: { kind: "answered", question: RULE.id }
		},
		{ section: "Child" }
	);
	const both = variable(
		uuid(133),
		"Both1",
		{
			label: "Both",
			exportColumn: "Both",
			kind: "text",
			dependsOn: {
				kind: "all",
				of: [
					{ kind: "answered", question: deeper.id },
					{ kind: "equals", question: PLAY_TYPE.id, option: "physical" }
				]
			}
		},
		{ section: "Child" }
	);
	const preview = previewDefinition(both, byIdOf([PLAY_TYPE, RULE, deeper, both]));
	assert.deepEqual(
		preview.raw.questions.map(question => question.code),
		["PlayType1", "Climb1", "Climb2", "Both1"]
	);
	assert.equal(
		askedFirst(preview.before),
		"Observers answer PlayType1, Climb1 and Climb2 first, because this question depends on them."
	);
});

test("a parent the library does not list leaves the rule out, and options that followed it stay visible", () => {
	const rule = previewDefinition(RULE, byIdOf([RULE]));
	assert.deepEqual(rule.missing, [PLAY_TYPE.id]);
	assert.equal(rule.raw.questions.length, 1);
	assert.equal(rule.raw.questions[0].dependsOn, undefined);
	assert.equal(rule.raw.questions[0].openedBy, undefined);
	const follows = previewDefinition(FOLLOWS, byIdOf([FOLLOWS]));
	assert.equal(follows.raw.questions[0].dynamicFrom, undefined);
	assert.deepEqual(follows.raw.questions[0].options, [{ code: "run", label: "Running" }]);
});
