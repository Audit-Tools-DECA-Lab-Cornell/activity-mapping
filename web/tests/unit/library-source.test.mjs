import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import { AGE1, entry, library, PROJECT_AGE1, SITE, sourceTag, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

const { hasSourceTags, retryHelps, sourceLevel, sourceState, usageText, variableHref } =
	await load("features/library/source.ts");

const ORG_SLUG = "org";
const PROJECT_CODE = "proj";
const FAILURE = { code: "unavailable", kind: "retry", message: "The library did not answer. Try again." };
const SITE_VARIABLE = variable(
	uuid(201),
	"Bench1",
	{ label: "Benches", exportColumn: "Benches", kind: "number" },
	{ level: "site", group: "Setting Details", section: "Setting" }
);
const done = (variables, sites = [SITE]) => ({ status: "done", library: library(variables, sites) });
const state = (tag, load) => sourceState(tag, load, ORG_SLUG, PROJECT_CODE);

test("before the read answers, a source is being checked", () => {
	const tag = sourceTag(AGE1);
	assert.deepEqual(state(tag, { status: "idle" }), { kind: "checking" });
	assert.deepEqual(state(tag, { status: "loading" }), { kind: "checking" });
});

test("a failed read leaves the source unchecked, never gone, and keeps why", () => {
	assert.deepEqual(state(sourceTag(AGE1), { status: "failed", failure: FAILURE }), {
		kind: "unchecked",
		failure: FAILURE
	});
});

test("a variable the read lists by its UUID is found and links to its own page in the project's library", () => {
	const listed = entry(AGE1, 2);
	const found = state(sourceTag(AGE1), { status: "done", library: library([entry(PROJECT_AGE1), listed]) });
	assert.equal(found.kind, "found");
	assert.equal(found.entry, listed);
	assert.equal(found.href, `/o/org/p/proj/library/variables/${AGE1.id}`);
	assert.equal(variableHref("org", "proj", AGE1.id), `/o/org/p/proj/library/variables/${AGE1.id}`);
	assert.equal(variableHref("org", "proj", "a b&c"), "/o/org/p/proj/library/variables/a%20b%26c");

	// A read again on its way, or one that failed after a save, still knows the variable.
	const refreshing = { ...done([listed]), refreshing: true };
	assert.equal(state(sourceTag(AGE1), refreshing).kind, "found");
	assert.equal(state(sourceTag(AGE1), { ...done([listed]), refreshFailure: FAILURE }).kind, "found");
});

test("a variable the read does not list is gone, even when another variable has its code", () => {
	assert.deepEqual(state(sourceTag(AGE1), done([])), { kind: "gone" });
	// Project Age1 shares Universal Age1's code but is a different variable.
	assert.equal(PROJECT_AGE1.code, AGE1.code);
	assert.deepEqual(state(sourceTag(AGE1), done([PROJECT_AGE1])), { kind: "gone" });
	// Nor does a tag whose saved code was edited stop it from being found by its UUID.
	assert.equal(state(sourceTag(AGE1, { code: "Renamed" }), done([AGE1])).kind, "found");
});

test("a variable missing while the list is read again, or after that read failed, is not yet gone", () => {
	// Saved to the library a moment ago: the list on screen predates it until the read again answers.
	assert.deepEqual(state(sourceTag(AGE1), { ...done([PROJECT_AGE1]), refreshing: true }), { kind: "checking" });
	assert.deepEqual(state(sourceTag(AGE1), { ...done([PROJECT_AGE1]), refreshFailure: FAILURE }), {
		kind: "unchecked",
		failure: FAILURE
	});
	// Only a good read that lacks it says it is gone.
	assert.deepEqual(state(sourceTag(AGE1), done([PROJECT_AGE1])), { kind: "gone" });
});

test("the level reads as the library names it; a site's variable by its site's name once found", () => {
	const siteTag = sourceTag(SITE_VARIABLE);
	assert.equal(siteTag.level, "site");
	const found = state(siteTag, done([SITE_VARIABLE]));
	assert.equal(sourceLevel(siteTag, found, [SITE]), "Fall Creek site");
	assert.equal(sourceLevel(siteTag, found, []), "Site", "a site the read does not name");
	assert.equal(sourceLevel(siteTag, { kind: "gone" }, [SITE]), "Site");
	assert.equal(sourceLevel(siteTag, { kind: "checking" }, [SITE]), "Site");
	assert.equal(sourceLevel(siteTag, { kind: "unchecked", failure: FAILURE }, [SITE]), "Site");

	const universal = sourceTag(AGE1);
	assert.equal(sourceLevel(universal, state(universal, done([AGE1])), [SITE]), "Universal");
	assert.equal(sourceLevel(sourceTag(PROJECT_AGE1), { kind: "gone" }, []), "Project");
	assert.equal(sourceLevel({ ...universal, level: "organization" }, { kind: "checking" }, []), "Organization");
});

test("usage counts saved forms in this project", () => {
	assert.equal(usageText(0), "No saved form in this project uses it yet.");
	assert.equal(usageText(1), "Used in 1 saved form in this project.");
	assert.equal(usageText(2), "Used in 2 saved forms in this project.");
	assert.equal(usageText(12), "Used in 12 saved forms in this project.");
	// A viewer's count covers only the forms they can open.
	assert.equal(usageText(0, "open"), "No form you can open in this project uses it yet.");
	assert.equal(usageText(1, "open"), "Used in 1 form you can open in this project.");
	assert.equal(usageText(3, "open"), "Used in 3 forms you can open in this project.");
});

test("on the organization's pages usage counts the organization's forms", () => {
	assert.equal(usageText(0, "project", "organization"), "No saved form in this organization uses it yet.");
	assert.equal(usageText(1, "project", "organization"), "Used in 1 saved form in this organization.");
	assert.equal(usageText(4, "project", "organization"), "Used in 4 saved forms in this organization.");
	assert.equal(usageText(2, "open", "organization"), "Used in 2 forms you can open in this organization.");
	// The scope is optional, so the form editor's source line still counts the project's forms.
	assert.equal(usageText(2, "project"), usageText(2, "project", "project"));
});

test("hasSourceTags says whether saving a definition can change the usage counts", () => {
	assert.equal(hasSourceTags({ questions: [] }), false);
	assert.equal(hasSourceTags({ questions: [{ id: "notes" }, { id: "age" }] }), false);
	assert.equal(hasSourceTags({ questions: [{ id: "notes" }, { id: "age", librarySource: sourceTag(AGE1) }] }), true);
});

test("reading again can help after anything but a refusal", () => {
	assert.equal(retryHelps(FAILURE), true);
	assert.equal(retryHelps({ code: "token_invalid", kind: "sign-in", message: "You were signed out." }), true);
	assert.equal(retryHelps({ code: "role_required", kind: "rejected", message: "Only project managers…" }), false);
});
