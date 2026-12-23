import assert from "node:assert/strict";
import test from "node:test";

import React from "react";

import { PROJECT, uuid } from "./fixtures.mjs";
import { library, NOW, SITE, variable } from "./library-fixtures.mjs";
import { answer, askToLeave, elsewhere, lose, open, run, sent } from "./library-screens.mjs";
import { load } from "./support.mjs";

/**
 * WEB-63: what New variable, a variable's page and its delete dialog do when the library answers late, or its answer
 * never arrives. A lost save is read back and never sent again; nothing typed is lost; a page the person has left
 * takes them nowhere; and nothing on screen claims more than the library has said.
 */
const { NewVariableScreen } = await load("features/library/NewVariableScreen.tsx");
const { VariableScreen } = await load("features/library/VariableScreen.tsx");
const { levelChoices } = await load("features/library/authoring.ts");

const PLACE = { scope: "project", org: "org", project: "study" };
const LIBRARY = "/o/org/p/study/library";
const CHOICES = levelChoices("project", { projectManager: true, orgManager: false }, [SITE]);
const detail = (item, more = {}) => {
	const next = { ...item, ...more };
	return { ...next, etag: `"library-variable:${item.id}:${next.revision}"`, created_at: NOW, updated_at: NOW };
};
const SHADE = variable(
	uuid(500),
	"Shade1",
	{ label: "Shade over the child", exportColumn: "Shade", kind: "text" },
	{ level: "project", revision: 3 }
);
const shade = (label, revision) => detail({ ...SHADE, settings: { ...SHADE.settings, label } }, { revision });
const BENCH = variable(
	uuid(600),
	"Bench1",
	{ label: "Bench in use", exportColumn: "Bench", kind: "one" },
	{ level: "project" }
);
const CREATED = { status: "created", variables: [{ clientKey: "variable", variable: detail(BENCH) }] };
const read = variables => ({ status: "done", library: library(variables, [SITE]) });
const NO_ANSWER = { status: "unconfirmed", message: "Activity Mapper could not confirm the save.", again: true };

const WORDING = "Question Text";
const UNCHECKED =
	/Activity Mapper could not confirm the save\. Your wording is still here\. Check again before you save again\./;

/** A saved variable's page, as someone who may change it opens it. */
const savedPage = () =>
	open(
		React.createElement(VariableScreen, {
			place: PLACE,
			projectId: PROJECT,
			placeName: "Study",
			detail: detail(SHADE),
			usage: { can_edit: true, used_in_forms: 0, forms: [], templates: [], dependent_variables: [] },
			library: library([SHADE], [SITE]),
			timeZone: "UTC"
		})
	);

/** New variable at the Project level, filled in. */
async function newVariable() {
	const view = await open(
		React.createElement(NewVariableScreen, {
			place: PLACE,
			choices: CHOICES,
			filter: null,
			variables: [SHADE],
			timeZone: "UTC"
		})
	);
	await view.press("Continue");
	await view.type("Code", "Bench1");
	await view.type("Group", "Seats");
	await view.type(WORDING, "Bench in use");
	await view.type("Data column", "Bench");
	return view;
}

/* ── Late answers ─────────────────────────────────────────────────────────── */

test("a create answered in time opens the variable's page; after the person left, it is only said", async () => {
	for (const { left, typed } of [{ left: false }, { left: true }, { left: true, typed: true }]) {
		const view = await newVariable();
		await view.press("Save variable");
		// What was typed since went with the page, so the message does not say that it is still here.
		if (typed) await view.type(WORDING, "Bench in use at noon");
		if (left) await view.close();
		await answer(CREATED);
		assert.deepEqual(run.went, left ? [] : [`${LIBRARY}/variables/${BENCH.id}`]);
		assert.equal(run.toasts.length, 1);
		assert.equal(run.toasts[0].title, "Bench1 is saved");
		assert.doesNotMatch(run.toasts[0].description, /still here/);
	}
});

test("a delete answered in time goes back to the library; after the person left, it is only said", async () => {
	for (const left of [false, true]) {
		const view = await savedPage();
		await view.toggle("Delete", true);
		await view.dialog("Delete").press("Delete variable");
		assert.deepEqual(sent(), ["deleteVariableAction"]);
		if (left) await view.close();
		await answer({ status: "deleted" });
		assert.deepEqual(run.went, left ? [] : [LIBRARY]);
		assert.deepEqual(
			run.toasts.map(toast => toast.title),
			["Shade1 is deleted"]
		);
	}
});

test("a save and a delete each wait for their own answer, not for another page's", async () => {
	const view = await savedPage();
	const finish = await elsewhere();
	await view.type(WORDING, "Shade at noon");
	await view.press("Save changes");
	assert.equal(view.button("Save changes").busy, true);
	await answer({ status: "stale" });
	assert.equal(view.button("Save changes").busy, false);
	assert.match(view.said(), /Nothing was saved\. This variable changed since you opened it\./);

	await view.toggle("Delete", true);
	await view.dialog("Delete").press("Delete variable");
	// A sent delete cannot be called back: the dialog says it may still go through, and still closes when asked.
	assert.match(
		view.dialog("Delete").said(),
		/The delete is on its way\. You can close this, but it may still go through/
	);
	assert.equal(view.dialog("Delete").button("Close").disabled, undefined);
	await view.toggle("Delete", false);
	assert.equal(Boolean(view.dialog("Delete")), false, "a delete on its way never holds the dialog open");
	await answer({ status: "stale", message: "Nothing was deleted." });
	assert.equal(run.toasts.at(-1)?.title, "Nothing was deleted.", "what it ended in is told");
	await view.toggle("Delete", true);
	assert.match(view.dialog("Delete").said(), /Nothing was deleted\./, "and kept for when the dialog opens again");
	await view.toggle("Delete", false);
	assert.equal(Boolean(view.dialog("Delete")), false, "answered, it closes");
	await finish();
});

test("what was typed while a create ran stays, and saving it changes the variable just made", async () => {
	const view = await newVariable();
	await view.press("Save variable");
	await view.type(WORDING, "Bench in use at noon");
	await answer(CREATED);
	assert.deepEqual(run.went, []);
	assert.match(run.toasts[0].description, /What you changed while it saved is still here\./);
	assert.equal(view.value(WORDING), "Bench in use at noon");
	assert.equal(view.status(), "Unsaved changes");

	await view.press("Save changes");
	assert.deepEqual(sent(), ["createVariablesAction", "replaceVariableAction"]);
	assert.equal(run.calls[1].input.variable, BENCH.id);
	assert.equal(run.calls[1].input.etag, CREATED.variables[0].variable.etag);
	// Reloading this page would start another new variable, so the way to the latest is the variable's own page.
	await answer({ status: "stale" });
	assert.match(view.said(), /Nothing was saved\. This variable changed since it was saved here\. Open it to see/);
	assert.deepEqual(view.links(), [["Open Bench1", `${LIBRARY}/variables/${BENCH.id}`]]);
	assert.equal(Boolean(view.button("Reload")), false);
	assert.equal(view.value(WORDING), "Bench in use at noon");

	await view.press("Save changes");
	await answer({ status: "saved", variable: detail(BENCH, { revision: 2 }) });
	assert.deepEqual(run.went, [`${LIBRARY}/variables/${BENCH.id}`]);
});

test("a save that lands while leaving is being asked about takes the person where they were going", async () => {
	const view = await newVariable();
	await view.press("Save variable");
	await askToLeave("/o/org/p/study/forms");
	assert.ok(view.dialog("Leave"));
	await answer(CREATED);
	assert.deepEqual(run.went, ["/o/org/p/study/forms"]);
	assert.equal(Boolean(view.dialog("Leave")), false);

	// Not when something typed since is still unsaved: the question stands.
	const other = await newVariable();
	await other.press("Save variable");
	await other.type(WORDING, "Bench in use at noon");
	await askToLeave("/o/org/p/study/forms");
	await answer(CREATED);
	assert.deepEqual(run.went, []);
	assert.ok(other.dialog("Leave"));
});

/* ── A change whose answer was lost ───────────────────────────────────────── */

test("a lost change is read back once, and only what was sent counts as saved", async () => {
	const view = await savedPage();
	await view.type(WORDING, "Shade at noon");
	await view.press("Save changes");
	await view.type(WORDING, "Shade at noon, east side");
	await lose();
	assert.deepEqual(sent(), ["replaceVariableAction", "checkReplaceAction"]);
	assert.deepEqual(run.calls[1].input, run.calls[0].input, "asked about exactly what was sent");
	await answer({ status: "saved", variable: shade("Shade at noon", 4) });
	assert.equal(run.toasts.at(-1).title, "Shade1 is saved");
	assert.equal(view.value(WORDING), "Shade at noon, east side");
	assert.equal(view.status(), "Unsaved changes");

	// The next save stands on the version that landed.
	await view.press("Save changes");
	assert.match(run.calls[2].input.etag, /:4"$/);
	await answer({ status: "saved", variable: shade("Shade at noon, east side", 5) });
	assert.equal(view.status(), "All changes saved");
	assert.deepEqual(view.notes(), []);
});

test("a lost change that did not land, or that may have, is said as what it is", async () => {
	const SETTLED = "Unsaved changes";
	const OPEN = "Not confirmed as saved";
	const cases = [
		[{ status: "failed", message: "The variable is unchanged, so nothing was saved." }, /unchanged/, SETTLED],
		[{ status: "stale" }, /^Nothing was saved\. This variable changed/, SETTLED],
		[
			{ status: "stale", unsure: true },
			/^Activity Mapper could not confirm the save\. This variable changed/,
			OPEN
		],
		[{ ...NO_ANSWER, message: "It is no longer in the library.", again: false }, /no longer in the library/, OPEN]
	];
	for (const [result, says, status] of cases) {
		const view = await savedPage();
		await view.type(WORDING, "Shade at noon");
		await view.press("Save changes");
		await lose();
		await answer(result);
		assert.deepEqual(sent(), ["replaceVariableAction", "checkReplaceAction"]);
		assert.equal(view.notes().length, 1);
		assert.match(view.notes()[0], says);
		assert.equal(view.status(), status);
		assert.equal(view.value(WORDING), "Shade at noon");
		assert.equal(Boolean(view.button("Check again")), false, "asking again could not tell more");
		assert.deepEqual(run.toasts, []);
	}
});

test("a check that was not answered is asked again when the person says so, and the save is never sent twice", async () => {
	const view = await savedPage();
	await view.type(WORDING, "Shade at noon");
	await view.press("Save changes");
	await lose();
	await lose();
	assert.match(view.said(), UNCHECKED);
	assert.doesNotMatch(view.said(), /Nothing was saved/);
	assert.equal(view.status(), "Not confirmed as saved");

	await view.press("Check again");
	assert.deepEqual(run.focused, ["Save changes"], "focus goes to the button that stays");
	assert.equal(view.button("Save changes").busy, true);
	await answer(NO_ANSWER);
	assert.match(view.said(), UNCHECKED);
	await view.press("Check again");
	await answer({ status: "saved", variable: shade("Shade at noon", 4) });
	assert.deepEqual(sent(), [
		"replaceVariableAction",
		"checkReplaceAction",
		"checkReplaceAction",
		"checkReplaceAction"
	]);
	assert.equal(view.status(), "All changes saved");
	assert.deepEqual(view.notes(), []);
});

test("a save refused because an earlier, unconfirmed one landed keeps both: that one saved, the newer one unsaved", async () => {
	const view = await savedPage();
	await view.type(WORDING, "Shade at noon");
	await view.press("Save changes");
	await lose();
	await lose();
	await view.type(WORDING, "Shade at one");
	await view.press("Save changes");
	await answer({ status: "stale" });
	assert.equal(run.calls.length, 4);
	assert.equal(run.calls[3].name, "checkReplaceAction");
	assert.deepEqual(run.calls[3].input, run.calls[0].input, "asks about the earlier save");
	await answer({ status: "saved", variable: shade("Shade at noon", 4) });
	assert.equal(run.toasts.at(-1).title, "Shade1 is saved");
	assert.doesNotMatch(view.said(), /Nothing was saved/);
	assert.equal(view.value(WORDING), "Shade at one");
	assert.equal(view.status(), "Unsaved changes");
	await view.press("Save changes");
	assert.match(run.calls[4].input.etag, /:4"$/);
});

test("Discard puts the saved wording back, and a save that was not confirmed is still said", async () => {
	const view = await savedPage();
	await view.type(WORDING, "Shade at noon");
	await view.press("Save changes");
	await lose();
	await lose();
	await view.press("Discard changes");
	assert.equal(view.value(WORDING), SHADE.settings.label);
	assert.match(view.said(), UNCHECKED);
	assert.equal(view.status(), "Not confirmed as saved");
	assert.ok(view.button("Check again"));
});

test("a refusal after a lost save is said, and the lost save again once the refused changes are discarded", async () => {
	const view = await savedPage();
	await view.type(WORDING, "Shade at noon");
	await view.press("Save changes");
	await lose();
	await lose();
	await view.press("Save changes");
	await answer({ status: "failed", message: "Nothing was saved. Try again in a minute." });
	assert.deepEqual(view.notes(), ["Nothing was saved. Try again in a minute."]);
	assert.equal(view.status(), "Not confirmed as saved", "a refusal does not settle the save before it");
	await view.press("Discard changes");
	assert.equal(view.notes().length, 1);
	assert.match(view.notes()[0], UNCHECKED);
});

/* ── A create whose answer was lost ───────────────────────────────────────── */

test("a lost create is never sent again: the library is read, and the person judges what it holds", async () => {
	// The call never came back to the page, or Activity Mapper had no answer from the library.
	for (const lost of [() => lose(), () => answer({ status: "unconfirmed" })]) {
		const view = await newVariable();
		await view.press("Save variable");
		await lost();
		assert.deepEqual(sent(), ["createVariablesAction", "readScopeLibraryAction"]);
		await answer(read([SHADE, BENCH]));
		const found =
			/did not confirm the save\. This library now has a variable with the code Bench1\. Open it to check/;
		assert.match(view.said(), found);
		assert.deepEqual(view.links(), [["Open Bench1", `${LIBRARY}/variables/${BENCH.id}`]]);
		assert.equal(view.status(), "Not confirmed as saved");
		assert.deepEqual([run.went, run.toasts], [[], []]);

		// Saved again under the same code, it is refused: that one may be theirs, so another code is not suggested.
		await view.press("Save variable");
		await answer({
			status: "refused",
			refusal: {
				code: "library_code_conflict",
				issues: [],
				taken: { code: "Bench1", level: "project", existing_variable_id: BENCH.id }
			}
		});
		assert.match(view.said(), found);
		assert.doesNotMatch(view.said(), /Choose another code/);
	}
});

test("a lost create the library does not list, or that could not be looked for, can be checked again", async () => {
	const view = await newVariable();
	await view.press("Save variable");
	await lose();
	await answer(read([SHADE]));
	assert.match(view.said(), /did not confirm the save, and this library has no variable with the code Bench1\./);
	await view.press("Check again");
	await lose();
	assert.match(view.said(), UNCHECKED);
	await view.press("Check again");
	await answer(read([SHADE, BENCH]));
	assert.deepEqual(
		view.links().map(([words]) => words),
		["Open Bench1"]
	);
	assert.deepEqual(sent().slice(1), Array(3).fill("readScopeLibraryAction"));

	// A read that was refused would be refused again, so it says why instead.
	const other = await newVariable();
	await other.press("Save variable");
	await lose();
	const failure = { code: "role_required", kind: "rejected", message: "Only managers can open this library." };
	await answer({ status: "failed", failure });
	assert.match(other.said(), /could not confirm the save\. Your wording is still here\. Only managers can open/);
	assert.equal(Boolean(other.button("Check again")), false);
});

/* ── Leaving ──────────────────────────────────────────────────────────────── */

test("the question about leaving says only what is known", async () => {
	const asked = async view => {
		await askToLeave("/elsewhere");
		const words = view.dialog("Leave").said();
		await view.toggle("Leave", false);
		assert.deepEqual(run.went, []);
		return words;
	};
	const fresh = await newVariable();
	assert.match(await asked(fresh), /^Leave without saving\? This variable is not saved\. .* nothing is added/);
	await fresh.press("Save variable");
	assert.match(await asked(fresh), /^Leave this page\? Your save is still on its way/);
	await lose();
	await lose();
	assert.match(await asked(fresh), /has not confirmed your last save, so the library may or may not have this/);

	const saved = await savedPage();
	await saved.type(WORDING, "Shade at noon");
	assert.match(await asked(saved), /^Leave without saving\? .* the library keeps the variable as it was\./);
	await saved.press("Save changes");
	assert.match(await asked(saved), /^Leave this page\? Your save is still on its way/);
	await lose();
	await lose();
	const unsure = await asked(saved);
	assert.match(unsure, /has not confirmed your last save, so the library may or may not have your changes\./);
	assert.doesNotMatch(unsure, /keeps the variable as it was/);
});
