import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { act, create } from "react-test-renderer";
import ts from "typescript";

import { uuid } from "./fixtures.mjs";
import {
	AGE1,
	AGE2,
	BY_ID,
	draft,
	entry,
	FOLLOWS,
	library,
	NOW,
	PLAY_FORM,
	PLAY_TYPE,
	PROJECT_AGE1,
	question,
	RULE,
	SHADE,
	SITE,
	sourceTag,
	variable
} from "./library-fixtures.mjs";
import { load } from "./support.mjs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = new URL("../../src/", import.meta.url);
const element = name => `export const ${name}=p=>React.createElement("${name}",p,p.children);`;

/**
 * A stand-in for the page's focus. The renderer has no page, so every element the panel keeps a ref to gets
 * a node whose focus() makes it the active element. Nothing active is the body, as in a browser once the
 * focused element was taken off the page; a test sets `page.active = null` for that.
 */
const page = { active: null };
const BODY = { type: "body", props: {} };
globalThis.document = {
	body: BODY,
	get activeElement() {
		return page.active ?? BODY;
	}
};
const createNodeMock = node => ({
	type: node.type,
	props: node.props,
	focus() {
		page.active = this;
	},
	scrollIntoView() {}
});
// The sheet's Radix dialog becomes plain elements too, so its close callback can be called directly. Its
// stand-in has a made-up address under src/, so that it can import React like the files beside it.
const RADIX_URL = new URL("view-test-radix-ui.mjs", src).href;
const DIALOG_PARTS = ["Root", "Portal", "Overlay", "Content", "Title", "Description"];
const RADIX = `import React from "react"; export const Dialog = {${DIALOG_PARTS.map(
	part => `${part}: p => p.open === false ? null : React.createElement("Dialog.${part}", p, p.children)`
).join(", ")}};`;
// Contour's visual primitives become plain elements; the panel's state, rules and words stay real. Menu.tsx
// imports next/link, which Node cannot resolve, so it is replaced whole.
const mocks = {
	Button: ["Button"],
	Checkbox: ["Checkbox"],
	Dialog: ["Dialog", "DialogClose"],
	FactsList: ["FactsList"],
	Field: ["Field"],
	Icon: ["Icon"],
	IconButton: ["IconButton"],
	Menu: ["Menu", "MenuTrigger", "MenuContent", "MenuRadioGroup", "MenuRadioItem"],
	Note: ["Note"],
	ScreenState: ["ScreenState"],
	Select: ["Select"],
	StateBadge: ["StateBadge"],
	TextInput: ["TextInput"],
	TextLink: ["TextLink"]
};
registerHooks({
	resolve(specifier, context, next) {
		if (specifier === "radix-ui" && context.parentURL?.endsWith("/features/library/LibraryPanel.tsx"))
			return { url: RADIX_URL, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url === RADIX_URL) return { format: "module", shortCircuit: true, source: RADIX };
		const relative = url.startsWith(src.href) ? url.slice(src.href.length) : "";
		const name = Object.keys(mocks).find(name => relative === `components/contour/${name}.tsx`);
		if (name)
			return {
				format: "module",
				shortCircuit: true,
				source: `import React from "react"; ${mocks[name].map(element).join(" ")}`
			};
		if (url.endsWith(".tsx"))
			return {
				format: "module",
				shortCircuit: true,
				source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
					compilerOptions: {
						module: ts.ModuleKind.ESNext,
						jsx: ts.JsxEmit.ReactJSX,
						target: ts.ScriptTarget.ESNext
					}
				}).outputText
			};
		return next(url, context);
	}
});
const { LibraryPanel, usePickerState } = await load("features/library/LibraryPanel.tsx");
const { SourceDetails } = await load("features/library/SourceDetails.tsx");
const { draftContext, pickVariable } = await load("features/library/pick.ts");
const { sourceState } = await load("features/library/source.ts");

const text = node =>
	(typeof node === "string" ? node : (node?.children ?? []).map(text).join(" ")).replace(/\s+/g, " ").trim();
const byText = (tree, type, label) => tree.root.findAllByType(type).filter(node => text(node) === label);
const row = (tree, item) => tree.root.find(node => node.type === "li" && node.props["data-variable"] === item.id);
const box = (tree, item) => row(tree, item).findAllByType("Checkbox")[0];
const addButton = tree => tree.root.findAllByType("Button").find(node => /^Add /.test(text(node)));
const status = tree => text(tree.root.findAll(node => node.type === "p" && node.props.role === "status")[0]);
const tick = (tree, item, on = true) => act(async () => box(tree, item).props.onCheckedChange(on));
const LIBRARY = [AGE1, AGE2, PLAY_TYPE, RULE, FOLLOWS, SHADE];
const FAILURE = { code: "unavailable", kind: "retry", message: "The library did not answer." };
const SIGNED_OUT = {
	code: "unknown",
	kind: "retry",
	message: "You were signed out. Open Activity Mapper in another tab, sign in, then try again here."
};
const UPDATED = {
	code: "unknown",
	kind: "rejected",
	message: "Activity Mapper was updated while this page was open. Reload the page and try again."
};
const detailsToggle = (tree, item) =>
	row(tree, item).find(node => node.type === "button" && /^Details/.test(text(node)));

/** The draft with Age1 copied in, where the library puts it: Question 02. */
function withAge1() {
	const pick = pickVariable(draftContext(PLAY_FORM), AGE1, BY_ID, () => null, NOW);
	assert.equal(pick.ok, true);
	return pick.raw;
}

/** The editor's side of the panel: its picker state, and whatever the test passes. */
function Harness(props) {
	const picker = usePickerState();
	return React.createElement(LibraryPanel, {
		id: "library-panel",
		mode: "inline",
		open: true,
		picker,
		// A draft built on this page: Question settings would offer to remove any of its questions.
		removable: () => true,
		onRetry: () => {},
		onAdd: () => {},
		onClose: () => {},
		returnFocus: { current: null },
		...props
	});
}

async function panel(props) {
	let tree;
	const current = { load: { status: "done", library: library(LIBRARY) }, raw: PLAY_FORM, ...props };
	await act(async () => {
		tree = create(React.createElement(Harness, current), { createNodeMock });
	});
	return {
		tree,
		rerender: next =>
			act(async () => {
				Object.assign(current, next);
				tree.update(React.createElement(Harness, { ...current }));
			}),
		close: () => act(async () => tree.unmount())
	};
}

test("the inline panel is a region named Library, with every variable under its group", async () => {
	const view = await panel({});
	const region = view.tree.root.findByType("section");
	assert.equal(region.props.id, "library-panel");
	const heading = view.tree.root.findByType("h2");
	assert.equal(region.props["aria-labelledby"], heading.props.id);
	assert.equal(text(heading), "Library");
	assert.equal(status(view.tree), "6 of 6 shown");
	assert.deepEqual(
		view.tree.root
			.findAll(node => node.type === "ul" && node.props.hidden === false)
			.map(node => node.props["aria-label"]),
		["Climate Conditions", "Play Type Details", "Target Child Details"]
	);
	const add = addButton(view.tree);
	assert.equal(text(add), "Add questions");
	assert.equal(add.props.disabled, true);
	assert.equal(add.props.disabledReason, "Tick the variables to add first.");
	await view.close();
});

test("ticking two children that share a parent counts it once, and Add inserts the parent first", async () => {
	const added = [];
	const view = await panel({ raw: withAge1(), onAdd: selection => added.push(selection) });
	assert.equal(box(view.tree, RULE).props.description, "Also adds PlayType1, needed for its display rule");
	assert.equal(box(view.tree, FOLLOWS).props.description, "Also adds PlayType1, needed for its answer options");

	await tick(view.tree, RULE);
	await tick(view.tree, FOLLOWS);
	assert.equal(box(view.tree, RULE).props.checked, true);
	assert.equal(box(view.tree, FOLLOWS).props.checked, true);
	assert.equal(status(view.tree), "6 of 6 shown · 2 ticked");
	const add = addButton(view.tree);
	assert.equal(text(add), "Add 3 questions");
	assert.equal(add.props.disabled, false);
	const notes = view.tree.root.find(node => node.type === "ul" && node.props["aria-label"] === "Also added");
	assert.deepEqual(notes.findAllByType("li").map(text), ["Also adds PlayType1, needed by Climb1 and PlaySub1."]);

	await act(async () => addButton(view.tree).props.onClick());
	assert.equal(added.length, 1);
	const [selection] = added;
	assert.equal(selection.ok, true);
	assert.deepEqual(
		selection.questions.map(item => item.librarySource.variableId),
		[PLAY_TYPE.id, FOLLOWS.id, RULE.id],
		"the parent first, once"
	);
	assert.deepEqual(
		selection.raw.questions.map(item => item.id),
		["target_child", "Child_AgeRange", "play_kind", "Play_Type_1", "Play_Subtype", "Climb_Height", "notes"]
	);
	assert.equal(selection.questions.find(item => item.id === "Climb_Height").dependsOn.question, "Play_Type_1");
	assert.equal(selection.questions.find(item => item.id === "Play_Subtype").dynamicFrom.question, "Play_Type_1");
	assert.equal(new Set(selection.questions.map(item => item.librarySource.copiedAt)).size, 1);

	// Unticking one child keeps the shared parent for the other.
	await tick(view.tree, FOLLOWS, false);
	assert.equal(text(addButton(view.tree)), "Add 2 questions");
	assert.equal(status(view.tree), "6 of 6 shown · 1 ticked");
	await view.close();
});

test("Cancel and the close button both close the panel without adding", async () => {
	let closed = 0;
	const added = [];
	const view = await panel({ onClose: () => (closed += 1), onAdd: selection => added.push(selection) });
	await tick(view.tree, AGE1);
	const [cancel] = byText(view.tree, "Button", "Cancel");
	await act(async () => cancel.props.onClick());
	assert.equal(closed, 1);
	const close = view.tree.root.findAllByType("IconButton").find(node => node.props.label === "Close the library");
	await act(async () => close.props.onClick());
	assert.equal(closed, 2);
	assert.deepEqual(added, []);
	await view.close();
});

test("a row in the form shows where it is, and a blocked row has no box to tick", async () => {
	const view = await panel({ raw: withAge1() });
	const inForm = row(view.tree, AGE1);
	assert.deepEqual(inForm.findAllByType("Checkbox"), []);
	assert.match(text(inForm), /In this form · Question 02/);

	const blocked = row(view.tree, AGE2);
	assert.deepEqual(blocked.findAllByType("Checkbox"), []);
	assert.match(
		text(blocked),
		/Cannot be added\. Uses the same data column as Age1 in this form\. Remove Age1 first\./
	);
	await view.close();
});

test("ticking Age1 takes Age2's box away and says why", async () => {
	const view = await panel({});
	assert.equal(row(view.tree, AGE2).findAllByType("Checkbox").length, 1);
	await tick(view.tree, AGE1);
	const blocked = row(view.tree, AGE2);
	assert.deepEqual(blocked.findAllByType("Checkbox"), []);
	assert.match(text(blocked), /Uses the same data column as Age1, which you ticked\. Untick Age1 first\./);
	await view.close();
});

test("a refused tick leaves the box unticked and says why under it", async () => {
	const view = await panel({});
	await tick(view.tree, RULE);
	// The manager gives a question of the draft PlayType1's data column while the panel is open: the ticked
	// Climb1 can no longer bring its parent, so nothing can join it.
	const [child, play, notes] = PLAY_FORM.questions;
	await view.rerender({
		raw: draft([child, play, question("Play_Type_1", "Play", { code: "PlayTyped", label: "Play typed" }), notes])
	});
	assert.match(box(view.tree, RULE).props.description, /^It can no longer be added: /);
	assert.equal(box(view.tree, AGE1).props.description, undefined);

	await tick(view.tree, AGE1);
	const refused = box(view.tree, AGE1);
	assert.equal(refused.props.checked, false);
	assert.match(refused.props.description, /^Not ticked\. It cannot join the variables you ticked: /);
	assert.equal(status(view.tree), "6 of 6 shown · 1 ticked");
	assert.equal(addButton(view.tree).props.disabled, true);

	// Unticking Climb1 takes the note away with its cause; ticking Age1 again then ticks it.
	await tick(view.tree, RULE, false);
	assert.equal(box(view.tree, AGE1).props.description, undefined, "the note does not name an unticked row");
	await tick(view.tree, AGE1);
	assert.equal(box(view.tree, AGE1).props.checked, true);
	assert.equal(box(view.tree, AGE1).props.description, undefined);
	await view.close();
});

test("only a refused tick is spoken, and pressing the refused box again says it again", async () => {
	const said = tree =>
		text(tree.root.find(node => node.props.className === "sr-only" && node.props.role === "status"));
	const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 150)));
	const view = await panel({});
	// A tick that lands is told by the box and the count line; nothing more is said.
	await tick(view.tree, RULE);
	await settle();
	assert.equal(said(view.tree), "");
	const [child, play, notes] = PLAY_FORM.questions;
	await view.rerender({
		raw: draft([child, play, question("Play_Type_1", "Play", { code: "PlayTyped", label: "Play typed" }), notes])
	});
	await tick(view.tree, AGE1);
	await settle();
	assert.equal(
		said(view.tree),
		"Age1 was not ticked. PlayType1, which Climb1 adds, uses the same data column as PlayTyped in this form. Remove PlayTyped first."
	);
	// The second press empties the region first, so a screen reader hears the same sentence again.
	await tick(view.tree, AGE1);
	assert.equal(said(view.tree), "");
	await settle();
	assert.match(said(view.tree), /^Age1 was not ticked\./);
	// Unticking says nothing either; the box says it.
	await tick(view.tree, RULE, false);
	await settle();
	assert.equal(said(view.tree), "");
	await view.close();
});

test("a refused tick's note follows the draft: once the row can join the ticked ones, it goes", async () => {
	const view = await panel({});
	await tick(view.tree, RULE);
	const [child, play, notes] = PLAY_FORM.questions;
	const taken = question("Play_Type_1", "Play", { code: "PlayTyped", label: "Play typed" });
	await view.rerender({ raw: draft([child, play, taken, notes]) });
	await tick(view.tree, AGE1);
	assert.match(box(view.tree, AGE1).props.description, /^Not ticked\. /);
	// The manager removes the question in the way: Climb1 can bring its parent again, and Age1 can join it.
	await view.rerender({ raw: PLAY_FORM });
	assert.equal(box(view.tree, AGE1).props.description, undefined);
	await view.close();
});

/* ── Focus when a control gives way ───────────────────────────────────────── */

test("the sheet gives focus back to Add from library as it closes, but not after the window widened", async () => {
	let returned = 0;
	const view = await panel({ mode: "sheet", returnFocus: { current: { focus: () => (returned += 1) } } });
	const content = view.tree.root.find(node => node.type === "Dialog.Content");
	let prevented = 0;
	const event = { preventDefault: () => (prevented += 1) };
	// Wider than 1024 px with the sheet open: the sheet goes, and the panel beside the list has focus by the
	// time the sheet hands it back.
	page.active = { type: "h2", props: { children: "Library" } };
	content.props.onCloseAutoFocus(event);
	assert.equal(returned, 0, "focus stays on the panel beside the list");
	// Closed: what had focus went with the sheet.
	page.active = null;
	content.props.onCloseAutoFocus(event);
	assert.equal(returned, 1);
	assert.equal(prevented, 2, "the sheet's own focus return is replaced each time");
	await view.close();
});

for (const mode of ["inline", "sheet"])
	test(`Try again keeps focus in the ${mode} panel, on its heading`, async () => {
		let retried = 0;
		const view = await panel({
			mode,
			load: { status: "failed", failure: FAILURE },
			onRetry: () => (retried += 1)
		});
		page.active = { type: "button", props: { children: "Try again" } };
		await act(async () => view.tree.root.findByType("ScreenState").props.actions.props.onClick());
		await view.rerender({ load: { status: "loading" } });
		assert.equal(retried, 1);
		assert.equal(document.activeElement.type, mode === "inline" ? "h2" : "Dialog.Title");
		assert.equal(document.activeElement.props.children, "Library");
		await view.close();
	});

test("Clear search focuses the emptied search, and Show every level the All chip", async () => {
	const view = await panel({});
	const search = () => view.tree.root.findByType("TextInput");
	await act(async () => search().props.onChange({ target: { value: "zzz" } }));
	const filtered = view.tree.root.findByType("ScreenState");
	assert.equal(filtered.props.kind, "filtered");
	page.active = null;
	await act(async () => filtered.props.actions.props.onClick());
	assert.equal(search().props.value, "");
	assert.equal(document.activeElement.type, "TextInput");
	assert.equal(document.activeElement.props.id, search().props.id);

	// The Project level holds none of these rows.
	const chip = view.tree.root.find(node => node.type === "button" && /^Project 0/.test(text(node)));
	await act(async () => chip.props.onClick());
	const empty = view.tree.root.findByType("ScreenState");
	assert.equal(empty.props.kind, "empty");
	page.active = null;
	await act(async () => empty.props.actions.props.onClick());
	const all = view.tree.root.find(node => node.type === "button" && /^All 6/.test(text(node)));
	assert.equal(all.props["aria-pressed"], true);
	assert.ok(all.props.ref, "the All chip is the one with a ref");
	assert.equal(document.activeElement.props.ref, all.props.ref);
	assert.equal(status(view.tree), "6 of 6 shown");
	await view.close();
});

test("unticking a row that could stay ticked only while ticked keeps focus in it, on its Details", async () => {
	const view = await panel({});
	await tick(view.tree, RULE);
	const [child, play, notes] = PLAY_FORM.questions;
	const taken = question("Play_Type_1", "Play", { code: "PlayTyped", label: "Play typed" });
	await view.rerender({ raw: draft([child, play, taken, notes]) });
	assert.match(box(view.tree, RULE).props.description, /^It can no longer be added: /);
	// The box had focus; unticking takes it off the page.
	page.active = null;
	await tick(view.tree, RULE, false);
	assert.deepEqual(row(view.tree, RULE).findAllByType("Checkbox"), []);
	assert.equal(document.activeElement.type, "button");
	assert.equal(document.activeElement.props["aria-controls"], detailsToggle(view.tree, RULE).props["aria-controls"]);
	await view.close();
});

test("a row's details say what it becomes and how many saved forms use it", async () => {
	const view = await panel({
		load: { status: "done", library: library([entry(AGE1, 3), ...LIBRARY.slice(1)]) }
	});
	const details = row(view.tree, AGE1).find(node => node.type === "button" && /^Details/.test(text(node)));
	assert.equal(details.props["aria-expanded"], false);
	await act(async () => details.props.onClick());
	const open = row(view.tree, AGE1);
	assert.match(text(open), /Becomes question Child_AgeRange in the Child section/);
	assert.match(text(open), /Used in 3 saved forms in this project\./);
	await view.close();
});

test("only a row that can be added says what it becomes; the others keep their facts", async () => {
	const blank = variable(uuid(140), "Blank1", { label: "No column here", exportColumn: "", kind: "text" });
	const view = await panel({ raw: withAge1(), load: { status: "done", library: library([...LIBRARY, blank]) } });
	for (const item of [AGE1, AGE2, blank]) {
		await act(async () => detailsToggle(view.tree, item).props.onClick());
		assert.doesNotMatch(text(row(view.tree, item)), /Becomes question/, item.code);
		const facts = row(view.tree, item).findByType("FactsList").props.items;
		assert.equal(facts.find(fact => fact.label === "Data column")?.value, item.settings.exportColumn || "None");
	}
	assert.match(text(row(view.tree, AGE1)), /In this form · Question 02/);
	assert.match(text(row(view.tree, blank)), /It has no data column, so it cannot become a question in a form\./);
	assert.doesNotMatch(text(row(view.tree, blank)), /with no data column/);
	await view.close();
});

test("a row's count waits while the library is read again, and is not shown as current once that failed", async () => {
	let retried = 0;
	const listed = library([entry(AGE1, 3), ...LIBRARY.slice(1)]);
	const view = await panel({
		load: { status: "done", library: listed, refreshing: true },
		onRetry: () => (retried += 1)
	});
	await act(async () => detailsToggle(view.tree, AGE1).props.onClick());
	assert.match(text(row(view.tree, AGE1)), /Checking how many saved forms use it…/);
	assert.doesNotMatch(text(row(view.tree, AGE1)), /Used in 3/);

	await view.rerender({ load: { status: "done", library: listed, refreshFailure: FAILURE } });
	const words = text(row(view.tree, AGE1));
	assert.match(words, /Couldn't check how many saved forms use it now\. The library did not answer\. Try again/);
	assert.doesNotMatch(words, /Used in 3/);
	// Try again gives way to "Checking…"; focus stays in the row, on its Details.
	page.active = null;
	const retry = row(view.tree, AGE1).find(node => node.type === "button" && text(node) === "Try again");
	await act(async () => retry.props.onClick());
	assert.equal(retried, 1);
	assert.equal(document.activeElement.props["aria-controls"], detailsToggle(view.tree, AGE1).props["aria-controls"]);

	await view.rerender({ load: { status: "done", library: listed } });
	assert.match(text(row(view.tree, AGE1)), /Used in 3 saved forms in this project\./);
	await view.close();
});

test("the panel waits for the library, and a failed read offers to try again", async () => {
	let retried = 0;
	const view = await panel({ load: { status: "loading" }, onRetry: () => (retried += 1) });
	assert.equal(view.tree.root.findByType("ScreenState").props.kind, "loading");
	assert.equal(addButton(view.tree), undefined);

	await view.rerender({
		load: {
			status: "failed",
			failure: { code: "unavailable", kind: "retry", message: "The library did not answer." }
		}
	});
	const state = view.tree.root.findByType("ScreenState");
	assert.equal(state.props.kind, "error");
	assert.equal(state.props.title, "Couldn't load the library.");
	await act(async () => state.props.actions.props.onClick());
	assert.equal(retried, 1);

	// A page older than Activity Mapper needs a reload: it says so, and offers no Try again.
	await view.rerender({ load: { status: "failed", failure: UPDATED } });
	const refused = view.tree.root.findByType("ScreenState");
	assert.equal(refused.props.title, "Couldn't open the library.");
	assert.equal(refused.props.body, UPDATED.message);
	assert.equal(refused.props.actions, undefined);
	await view.close();
});

/* ── The source line in Question settings ─────────────────────────────────── */

/** A manager editing a draft, unless `who` says otherwise. */
const EDITING = { editable: true, seesDrafts: true };

async function source(tag, load, onRetry = () => {}, who = EDITING) {
	let tree;
	const state = sourceState(tag, load, "org", "proj");
	await act(async () => {
		tree = create(
			React.createElement(SourceDetails, { tag, state, load, timeZone: "America/New_York", onRetry, ...who }),
			{ createNodeMock }
		);
	});
	return tree;
}
const links = tree => tree.root.findAllByType("TextLink");
const retryButton = tree => tree.root.findAll(node => node.type === "button" && text(node) === "Try again");
const facts = async tree => {
	const about = tree.root.find(node => node.type === "button" && text(node) === "About this copy");
	await act(async () => about.props.onClick());
	return Object.fromEntries(tree.root.findByType("FactsList").props.items.map(item => [item.label, item.value]));
};

test("a found source links its code to the variable and counts the saved forms that use it", async () => {
	const tree = await source(sourceTag(AGE1), { status: "done", library: library([entry(AGE1, 2)]) });
	const group = tree.root.find(node => node.props.role === "group");
	assert.equal(group.props["aria-label"], "Library source");
	assert.equal(group.props["aria-busy"], false);
	const [link] = links(tree);
	assert.equal(link.props.href, `/o/org/p/proj/library/variables/${AGE1.id}`);
	assert.equal(text(link), "Age1 , open it in the library");
	const words = text(tree.toJSON());
	assert.match(words, /From the Universal library · Age1/);
	assert.match(words, /Used in 2 saved forms in this project\. Saved forms only; edits here count once saved\./);
	assert.doesNotMatch(words, /edited in this form|no longer in the library|Couldn't check/);
	assert.deepEqual(await facts(tree), {
		Level: "Universal",
		Code: "Age1",
		Copied: "Dec 12, 2026, revision 1",
		"Edited in this form": "No",
		"In the library now": "Revision 1, as copied"
	});
});

test("an edited copy says so, and a newer library revision does not change it", async () => {
	const newer = { ...AGE1, revision: 3 };
	const tree = await source(sourceTag(AGE1, { edited: true }), {
		status: "done",
		library: library([entry(newer, 1)])
	});
	assert.equal(links(tree).length, 1);
	assert.match(
		text(tree.toJSON()),
		/From the Universal library · Age1 , open it in the library · edited in this form/
	);
	assert.match(text(tree.toJSON()), /Used in 1 saved form in this project\./);
	const record = await facts(tree);
	assert.equal(record["Edited in this form"], "Yes");
	// True of an edited copy too: what it says now is this form's, and later library revisions leave it be.
	assert.equal(record["In the library now"], "Revision 3. Changes in the library do not change this copy.");
});

test("while the library is still being read, the source line says it is checking", async () => {
	const tree = await source(sourceTag(AGE1), { status: "loading" });
	const group = tree.root.find(node => node.props.role === "group");
	assert.equal(group.props["aria-busy"], true);
	assert.deepEqual(links(tree), []);
	const words = text(tree.toJSON());
	assert.match(words, /From the Universal library · Age1 Checking the library…/);
	assert.doesNotMatch(words, /no longer in the library|Couldn't check|saved form/);
	assert.equal((await facts(tree))["In the library now"], "Checking…");
});

test("the count says whose it is, and invites edits only where the copy can be edited", async () => {
	const load = { status: "done", library: library([entry(AGE1, 2)]) };
	// A manager on a published or retired version: the same count, with nothing to edit here.
	const published = text(
		(await source(sourceTag(AGE1), load, () => {}, { editable: false, seesDrafts: true })).toJSON()
	);
	assert.match(published, /Used in 2 saved forms in this project\. Saved forms only\./);
	assert.doesNotMatch(published, /edits here/);
	// A viewer reads published and retired versions only, so the count is of the forms they can open.
	const viewer = text(
		(await source(sourceTag(AGE1), load, () => {}, { editable: false, seesDrafts: false })).toJSON()
	);
	assert.match(viewer, /Used in 2 forms you can open in this project\./);
	assert.doesNotMatch(viewer, /saved forms in this project|edits here/);
});

test("a deleted variable keeps the saved level and code, without a link", async () => {
	// Project Age1 has Age1's code but is another variable.
	const tree = await source(sourceTag(AGE1), { status: "done", library: library([entry(PROJECT_AGE1, 4)]) });
	assert.deepEqual(links(tree), []);
	const words = text(tree.toJSON());
	assert.match(words, /From the Universal library · Age1 · no longer in the library/);
	assert.doesNotMatch(words, /saved form/);
	assert.equal((await facts(tree))["In the library now"], "No longer in this project's library");
});

test("a failed read is never taken for a deletion: the saved words stay, unlinked, with Try again", async () => {
	let retried = 0;
	const tree = await source(sourceTag(AGE1), { status: "failed", failure: FAILURE }, () => (retried += 1));
	assert.deepEqual(links(tree), []);
	const words = text(tree.toJSON());
	assert.match(words, /From the Universal library · Age1/);
	assert.match(
		words,
		/Couldn't check the library, so this copy is not linked to its variable\. The library did not answer\./
	);
	assert.doesNotMatch(words, /no longer in the library/);
	// What the read says is announced as it arrives.
	const live = tree.root.find(node => node.props["aria-live"] === "polite");
	assert.match(text(live), /Couldn't check the library/);
	// Try again gives way to "Checking…": focus stays in the source line.
	page.active = null;
	const [retry] = retryButton(tree);
	await act(async () => retry.props.onClick());
	assert.equal(retried, 1);
	assert.equal(document.activeElement.props["aria-label"], "Library source");
	assert.equal((await facts(tree))["In the library now"], "Couldn't check");
});

test("a failed read says why, and offers Try again only when that can help", async () => {
	// Signed out: the reason says to sign in elsewhere, after which trying again here works.
	const signedOut = await source(sourceTag(AGE1), { status: "failed", failure: SIGNED_OUT });
	assert.match(text(signedOut.toJSON()), new RegExp(`not linked to its variable\\. ${SIGNED_OUT.message} Try again`));
	assert.equal(retryButton(signedOut).length, 1);

	// A page older than Activity Mapper needs a reload; Try again would fail the same way.
	const updated = await source(sourceTag(AGE1), { status: "failed", failure: UPDATED });
	assert.match(text(updated.toJSON()), new RegExp(`not linked to its variable\\. ${UPDATED.message}`));
	assert.deepEqual(retryButton(updated), []);

	// The same for the counts read again after a save.
	const listed = library([entry(AGE1, 2)]);
	const counts = await source(sourceTag(AGE1), { status: "done", library: listed, refreshFailure: UPDATED });
	assert.match(
		text(counts.toJSON()),
		new RegExp(`Couldn't check how many saved forms use it now\\. ${UPDATED.message}`)
	);
	assert.doesNotMatch(text(counts.toJSON()), /Used in 2/);
	assert.deepEqual(retryButton(counts), []);
});

test("while the read is on its way the source is being checked, and the usage waits for a read again", async () => {
	const checking = await source(sourceTag(AGE1), { status: "loading" });
	assert.equal(checking.root.find(node => node.props.role === "group").props["aria-busy"], true);
	assert.deepEqual(links(checking), []);

	const listed = library([entry(AGE1, 2)]);
	const refreshing = await source(sourceTag(AGE1), { status: "done", library: listed, refreshing: true });
	assert.match(text(refreshing.toJSON()), /Checking how many saved forms use it…/);
	assert.doesNotMatch(text(refreshing.toJSON()), /Used in 2/);

	let retried = 0;
	const failed = await source(
		sourceTag(AGE1),
		{ status: "done", library: listed, refreshFailure: FAILURE },
		() => (retried += 1)
	);
	assert.equal(links(failed).length, 1, "the variable is still known");
	assert.match(
		text(failed.toJSON()),
		/Couldn't check how many saved forms use it now\. The library did not answer\./
	);
	page.active = null;
	await act(async () => retryButton(failed)[0].props.onClick());
	assert.equal(retried, 1);
	assert.equal(document.activeElement.props["aria-label"], "Library source");
});

test("a site's variable names its site", async () => {
	const bench = variable(
		uuid(201),
		"Bench1",
		{ label: "Benches", exportColumn: "Benches", kind: "number" },
		{ level: "site", group: "Setting Details", section: "Setting" }
	);
	const tree = await source(sourceTag(bench), { status: "done", library: library([entry(bench)], [SITE]) });
	assert.match(text(tree.toJSON()), /From the Fall Creek site library · Bench1/);
	assert.match(text(tree.toJSON()), /No saved form in this project uses it yet\./);
});

test("a refresh that removes a ticked variable cannot silently add a partial selection", async () => {
	const added = [];
	const view = await panel({ onAdd: selection => added.push(selection) });
	await tick(view.tree, AGE1);
	await tick(view.tree, RULE);
	await view.rerender({ load: { status: "done", library: library(LIBRARY.filter(item => item !== AGE1)) } });
	const add = addButton(view.tree);
	assert.equal(add.props.disabled, true);
	await act(async () => add.props.onClick());
	assert.deepEqual(added, []);
	await act(async () => byText(view.tree, "Button", "Clear unavailable selections")[0].props.onClick());
	assert.equal(status(view.tree), "5 of 5 shown · 1 ticked");
	assert.equal(addButton(view.tree).props.disabled, false);
	await view.close();
});
