import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { act } from "react-test-renderer";

import { uuid } from "./fixtures.mjs";
import { draft, library, question, SITE, variable } from "./library-fixtures.mjs";
import { answer, lose, open, run, sent } from "./library-screens.mjs";
import { load } from "./support.mjs";

/**
 * WEB-66: "Save to library" in the real form editor when the library answers late, or its answer never arrives. The
 * save is never sent again on its own, a question is linked to a variable only when the person says it is theirs, and
 * the way to link it stays while they work on: after the dialog is closed, another question is chosen, or a question
 * is given a new ID.
 */
const { DraftEditorScreen } = await load("features/forms/DraftEditorScreen.tsx");

const SHADE = variable(
	uuid(500),
	"Shade1",
	{ label: "Shade over the child", exportColumn: "Shade", kind: "text" },
	{ level: "project", group: "Climate" }
);
const BENCH = question("bench", "Record", { label: "Bench in use", kind: "one" });
/** Its display rule needs the bench question, so the two are saved together. */
const WHO = question("who", "Record", {
	label: "Who uses it",
	extra: { dependsOn: { kind: "equals", question: "bench", option: "yes" } }
});
const FORM = draft([BENCH, WHO, question("notes", "Record", { label: "Notes" })]);
/** The variables a save of those questions makes in the Project library. */
const made = (id, code, more = {}) =>
	variable(id, code, { label: code, exportColumn: code, kind: "text" }, { level: "project", ...more });
const MADE_BENCH = made(uuid(610), "bench");
const MADE_WHO = made(uuid(611), "who");
const read = (...variables) => ({ status: "done", library: library([SHADE, ...variables], [SITE]) });
const created = (...entries) => ({
	status: "created",
	variables: entries.map(([clientKey, item]) => ({ clientKey, variable: item }))
});
const TAKEN = {
	status: "refused",
	refusal: {
		code: "library_code_conflict",
		issues: [],
		taken: { code: "notes", level: "project", existing_variable_id: uuid(612) }
	}
};
const DIALOG = "Save to library";
/** The Level field's option for the site's library. */
const AT_SITE = `site-${SITE.id}`;
const CHECKING = /Activity Mapper did not confirm the save\. Checking the library…/;

/** The form editor on a draft, with the settings of one question on screen. */
async function editor(id) {
	const view = await open(
		React.createElement(DraftEditorScreen, {
			org: "org",
			project: "study",
			version: { etag: "e1", code: "play-v2", state: "draft", formCode: "play", formName: "Play" },
			definition: FORM,
			base: null,
			baseProblem: null,
			canManage: true,
			collector: { plan: null, siteName: "Study", zoneId: null, zoneName: null, mapVersion: null }
		})
	);
	const page = {
		...view,
		dialog: () => view.dialog(DIALOG),
		select: next => act(async () => view.only("QuestionList").onSelect(next)),
		openDialog: () => view.press(DIALOG),
		closeDialog: () => view.toggle(DIALOG, false),
		/** Sends the save the dialog holds. */
		save: () => view.dialog(DIALOG).press(DIALOG),
		rename: async next => {
			await view.press("Edit ID");
			await view.type("Question ID", next);
			await view.press("Apply ID");
		},
		/** Each question of the draft with the variable it is linked to, and whether its copy is marked edited. */
		links: () =>
			view
				.only("QuestionList")
				.questions.filter(each => each.librarySource)
				.map(each => [each.id, each.librarySource.variableId, each.librarySource.edited])
	};
	await page.select(id);
	await page.openDialog();
	await answer(read());
	return page;
}

/** The bench and who questions saved together, and the answer lost. The form editor reads the library again. */
async function lostPair() {
	const page = await editor("who");
	await page.dialog().type("Group", "Seats");
	await page.save();
	assert.deepEqual(
		run.calls.at(-1).input.items.map(item => item.code),
		["bench", "who"]
	);
	await lose();
	return page;
}

const creates = () => sent().filter(name => name === "createVariablesAction").length;

/* ── Answered ─────────────────────────────────────────────────────────────── */

test("a confirmed save links the questions, and their source lines wait for the read again, never 'gone'", async () => {
	const page = await editor("who");
	await page.dialog().type("Group", "Seats");
	await page.save();
	await answer(created(["parent", MADE_BENCH], ["child", MADE_WHO]));
	assert.equal(Boolean(page.dialog()), false);
	assert.deepEqual(page.links(), [
		["bench", MADE_BENCH.id, false],
		["who", MADE_WHO.id, false]
	]);
	assert.equal(run.toasts.at(-1).title, "who is in the Project library");
	assert.match(run.toasts.at(-1).description, /Save the draft to keep its source/);
	// The list on screen was read before the save, so it does not hold the variable yet.
	assert.equal(sent().at(-1), "readEditorLibraryAction");
	assert.match(page.said(), /Checking the library/);
	assert.doesNotMatch(page.said(), /no longer in the library/);
	await answer(read(MADE_BENCH, MADE_WHO));
	assert.match(page.said(), /From the Project library/);
	assert.doesNotMatch(page.said(), /Checking the library|no longer in the library/);
});

test("an answer that comes once another question is chosen links its own question and closes no other dialog", async () => {
	const page = await editor("notes");
	await page.dialog().type("Group", "Seats");
	await page.save();
	const save = run.calls.at(-1);
	await page.closeDialog();
	assert.ok(page.dialog(), "a save on its way is answered here");
	// A draft save the form checker refused, say, brings another question on screen.
	await page.select("who");
	await page.openDialog();
	await answer(created(["child", made(uuid(612), "notes")]), save);
	assert.deepEqual(page.links(), [["notes", uuid(612), false]]);
	assert.ok(page.dialog(), "the dialog opened since stays open");
	assert.equal(run.toasts.at(-1).title, "notes is in the Project library");
});

test("an answer that comes after the form was left links nothing there, and says so", async () => {
	const page = await editor("notes");
	await page.dialog().type("Group", "Seats");
	await page.save();
	const calls = run.calls.length;
	await page.close();
	await answer(created(["child", made(uuid(612), "notes")]));
	assert.equal(run.toasts.length, 1);
	assert.equal(run.toasts[0].title, "notes is in the Project library");
	assert.match(run.toasts[0].description, /You left the form .* the question there is not linked to it\./);
	assert.equal(run.calls.length, calls, "the page that is gone reads nothing");
});

/* ── The answer was lost ──────────────────────────────────────────────────── */

test("a lost save is looked for in the library, and links both questions only when the person says so", async () => {
	const page = await lostPair();
	assert.equal(sent().at(-1), "readEditorLibraryAction");
	assert.match(page.dialog().said(), CHECKING);
	const { busy, busyLabel } = page.dialog().button(DIALOG);
	assert.deepEqual([busy, busyLabel], [true, "Checking…"], "no second save while the library is read");
	await answer(read(MADE_BENCH, MADE_WHO));
	assert.match(page.dialog().said(), /The Project library now has bench and who\. If they are the ones you saved/);
	assert.doesNotMatch(page.dialog().said(), /Nothing was saved/);
	assert.deepEqual(page.links(), [], "found is not linked");
	await page.dialog().press("Use bench and who for their questions");
	assert.deepEqual(page.links(), [
		["bench", MADE_BENCH.id, false],
		["who", MADE_WHO.id, false]
	]);
	assert.equal(creates(), 1, "the save is never sent again");

	// The draft's own save stores the links.
	await page.press("Save draft");
	assert.deepEqual(
		run.calls.at(-1).input.definition.questions.map(each => each.librarySource?.code),
		["bench", "who", undefined]
	);
});

test("a lost save can still be linked after the dialog was closed and another question was chosen", async () => {
	const page = await lostPair();
	await page.closeDialog();
	assert.match(page.said(), /Its last save to the library was not confirmed\./);
	await page.select("notes");
	assert.match(page.said(), /This question is not in a library\./, "another question knows nothing of it");
	await page.openDialog();
	assert.equal(page.dialog().value("Group"), "");
	assert.doesNotMatch(page.dialog().said(), /did not confirm/);
	await page.closeDialog();
	await answer(read(MADE_BENCH, MADE_WHO));

	await page.select("who");
	await page.openDialog();
	assert.equal(page.dialog().value("Group"), "Seats", "what was typed is still there");
	await page.dialog().press("Use bench and who for their questions");
	assert.deepEqual(
		page.links().map(([id]) => id),
		["bench", "who"]
	);
	assert.equal(creates(), 1);
});

test("the dialog opens again with the library, code and box the lost save was sent with", async () => {
	const page = await editor("who");
	await page.dialog().choose("Level", AT_SITE);
	await page.dialog().type("Group", "Seats");
	await page.dialog().type("Code", "Who9");
	await act(async () => page.dialog().only("Checkbox").onCheckedChange(false));
	await page.save();
	await lose();
	await page.closeDialog();
	await page.openDialog();
	assert.equal(page.dialog().choice("Level"), AT_SITE);
	assert.equal(page.dialog().value("Code"), "Who9");
	assert.equal(page.dialog().only("Checkbox").checked, false);

	// Another library or code typed since does not change what was sent, or where it is looked for.
	await page.dialog().choose("Level", "project");
	await page.dialog().type("Code", "Who10");
	await answer(read(made(uuid(613), "Who9"), made(uuid(614), "Who9", { level: "site" })));
	assert.match(page.dialog().said(), /The Site · Fall Creek library now has Who9\./);
	await page.dialog().press("Use Who9 for this question");
	assert.deepEqual(page.links(), [["who", uuid(614), false]]);
});

test("a read that failed after a lost save says so, and can be tried again when that can help", async () => {
	const page = await lostPair();
	await lose();
	assert.match(page.dialog().said(), /did not confirm the save, and the library could not be read\./);
	run.focused.length = 0;
	await page.dialog().press("Check again");
	assert.deepEqual(run.focused, [DIALOG], "focus goes to the button that stays");
	assert.match(page.dialog().said(), CHECKING);
	await answer({ status: "failed", failure: { code: "role_required", kind: "rejected", message: "Only managers." } });
	assert.match(page.dialog().said(), /the library could not be read\. Only managers\./);
	assert.equal(Boolean(page.dialog().button("Check again")), false, "it would be refused again");
	assert.equal(creates(), 1);
});

test("a library that does not hold the save says so; half of a pair is never offered", async () => {
	const page = await lostPair();
	await answer(read());
	assert.match(page.dialog().said(), /the Project library has no variable with the code bench or who\. Save again\./);
	await page.dialog().press("Check again");
	await answer(read(MADE_WHO));
	assert.match(page.dialog().said(), /now has who, but no variable with the code bench\. The two are saved together/);
	assert.deepEqual(
		page
			.dialog()
			.buttons()
			.filter(words => words.startsWith("Use ")),
		[]
	);
	await page.dialog().press("Check again");
	await answer(read(MADE_BENCH, MADE_WHO));
	assert.ok(page.dialog().button("Use bench and who for their questions"));
});

test("questions given a new ID since a lost save are linked under it, as edited copies", async () => {
	const page = await lostPair();
	await page.closeDialog();
	await page.rename("who_sits");
	await page.select("bench");
	await page.rename("seat");
	await answer(read(MADE_BENCH, MADE_WHO));
	await page.openDialog();
	await page.dialog().press("Use bench and who for their questions");
	// The library's data columns are the old IDs, so neither question is still a plain copy.
	assert.deepEqual(page.links(), [
		["seat", MADE_BENCH.id, true],
		["who_sits", MADE_WHO.id, true]
	]);
});

test("a question removed since a lost save is not linked, nor is a later one given its ID", async () => {
	const page = await lostPair();
	await page.closeDialog();
	await answer(read(MADE_BENCH, MADE_WHO));
	await page.press("Remove question");
	await page.select("notes");
	await page.rename("who");
	assert.match(page.said(), /This question is not in a library\./);
	await page.select("bench");
	await page.openDialog();
	await page.dialog().press("Use bench for this question");
	assert.deepEqual(page.links(), [["bench", MADE_BENCH.id, false]]);
});

test("saving again keeps the lost save until the new one goes through", async () => {
	const page = await editor("notes");
	await page.dialog().type("Group", "Seats");
	await page.save();
	await lose();
	await answer(read());
	await page.save();
	assert.doesNotMatch(page.dialog().said(), /did not confirm/, "nothing to judge while this one is on its way");
	await answer({ status: "failed", message: "Nothing was saved. Only managers can change this library." });
	assert.match(page.dialog().said(), /Only managers can change/);
	assert.match(page.dialog().said(), /has no variable with the code notes/, "still there to check");

	// The first save arrived after that read, so its own code is the one now taken: the library is read again.
	await page.save();
	await answer(TAKEN);
	assert.match(page.dialog().error("Code"), /already has a variable with the code notes/);
	assert.equal(sent().at(-1), "readEditorLibraryAction");
	await answer(read(made(uuid(612), "notes")));
	await page.dialog().press("Use notes for this question");
	assert.deepEqual(page.links(), [["notes", uuid(612), false]]);
	assert.equal(creates(), 3, "one save per press");

	// One that goes through is linked itself, and the lost one is forgotten.
	const other = await editor("notes");
	await other.dialog().type("Group", "Seats");
	await other.save();
	await lose();
	await answer(read());
	await other.save();
	await answer(created(["child", made(uuid(615), "notes")]));
	assert.deepEqual(other.links(), [["notes", uuid(615), false]]);
});

test("a save known not to have been sent says nothing was saved, and there is nothing to check", async () => {
	const { UnrecognizedActionError } = await import(
		new URL("../../node_modules/next/dist/client/components/unrecognized-action-error.js", import.meta.url).href
	);
	const page = await editor("notes");
	await page.dialog().type("Group", "Seats");
	await page.save();
	await act(async () => run.calls.at(-1).reject(new UnrecognizedActionError("Not found")));
	assert.match(page.dialog().said(), /Nothing was saved\./);
	assert.doesNotMatch(page.dialog().said(), /did not confirm/);
	assert.equal(sent().at(-1), "createVariablesAction", "the library is not read again");
	assert.equal(page.dialog().value("Group"), "Seats");
});
