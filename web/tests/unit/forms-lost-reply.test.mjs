import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { act, create } from "react-test-renderer";
import ts from "typescript";

import { load } from "./support.mjs";

/**
 * WEB-44 (audit C03, decision D34): the real form editor, with only the Server Action boundary replaced.
 * The fake "server" below holds one draft with the compare-and-set the API has (a write needs the etag the
 * draft has now, else it is refused with a conflict). A call can reject after the write was committed (a
 * lost reply), or without reaching the server at all (the server did not recognise the action).
 *
 * What the editor must do: stay mounted with the typed wording, say it could not confirm the save and never
 * "Nothing was saved", and on the next Save's conflict read the draft back: report the earlier save only
 * when the draft holds exactly the wording this page sent, and otherwise keep the wording and offer the
 * normal conflict choice. `e2e/action-failures.spec.ts` drives the same cases through a browser.
 */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const lost = {
	toasts: [],
	left: 0,
	reads: 0,
	server: null,
	rejectNext: null,
	refuseNext: null,
	leavingTo: null,
	hold: null
};
globalThis.__lostReply = lost;
const src = new URL("../../src/", import.meta.url);

const CONFLICT = {
	status: "failed",
	message: "Nothing was saved. This draft changed. Reload and review the latest draft before trying again.",
	conflict: true
};

const mocks = new Map([
	[
		"next/navigation",
		'export const useRouter=()=>({push(){},refresh(){}}); export const notFound=()=>{throw Error("not found")}; export const unstable_isUnrecognizedActionError=error=>error?.name==="UnrecognizedActionError";'
	],
	[
		"features/shell/useLeaveGuard.ts",
		"export const useLeaveGuard=()=>({leavingTo:globalThis.__lostReply.leavingTo,stay(){},leave(){globalThis.__lostReply.left++}});"
	],
	["components/contour/Toast.tsx", "export const useToast=()=>t=>globalThis.__lostReply.toasts.push(t);"],
	[
		"features/forms/actions.ts",
		`export const saveDraftAction = async input => {
			if (globalThis.__lostReply.hold) await globalThis.__lostReply.hold;
			const refusal = globalThis.__lostReply.refuseNext;
			if (refusal) { globalThis.__lostReply.refuseNext = null; return refusal; }
			const { server } = globalThis.__lostReply;
			if (input.etag !== server.etag) return ${JSON.stringify(CONFLICT)};
			server.definition = input.definition;
			server.etag = "e" + (Number(server.etag.slice(1)) + 1);
			const rejection = globalThis.__lostReply.rejectNext;
			if (rejection) { globalThis.__lostReply.rejectNext = null; throw rejection; }
			return { status: "done", etag: server.etag, revision: 1 };
		};
		export const readDraftAction = async () => {
			const { server } = globalThis.__lostReply;
			globalThis.__lostReply.reads++;
			return { status: "done", etag: server.etag, state: server.state, definition: server.definition };
		};
		export const startDraftAction = async () => ({ status: "failed", message: "not used" });`
	]
]);
const visuals = {
	"components/contour/Button.tsx": ["Button", "ButtonLink"],
	"components/contour/Dialog.tsx": ["Dialog", "DialogClose"],
	"components/contour/Island.tsx": ["Island"],
	"components/contour/Mono.tsx": ["Mono"],
	"components/contour/Note.tsx": ["Note"],
	"components/contour/PageHeader.tsx": ["PageHeader"],
	"components/contour/ScreenState.tsx": ["ScreenState"],
	"components/contour/Segmented.tsx": ["Segmented"],
	"components/contour/StateBadge.tsx": ["StateBadge"],
	"features/forms/AddQuestionDialog.tsx": ["AddQuestionDialog"],
	"features/forms/CollectorPreview.tsx": ["CollectorPreview"],
	"features/forms/QuestionList.tsx": ["QuestionList"],
	"features/forms/QuestionSettings.tsx": ["QuestionSettings"],
	"features/library/LibraryPanel.tsx": ["LibraryPanel"],
	"features/library/SourceDetails.tsx": ["SourceDetails"],
	// Save to library sends its own Server Action; these tests keep to the draft's.
	"features/library/SaveToLibraryDialog.tsx": ["SaveToLibraryDialog"]
};
// The pure helpers DraftEditorScreen takes from QuestionSettings, beside its stubbed component.
const SETTINGS_HELPERS = "export const saveProblem=()=>null; export const isRemovable=()=>false;";
// The library panel keeps its own state hook beside the stubbed panel; the editor's one library read is
// recorded, not sent, and the panel's width follows a desktop window.
const PANEL_HELPERS = "export const usePickerState=()=>({state:{},update(){},reset(){}});";
const LIBRARY_READ =
	'export const useEditorLibrary=()=>{const calls=(globalThis.__libraryReads??={ensure:0,refresh:0,refreshIfRead:0});return {load:{status:"idle"},ensure(){calls.ensure++},refresh(){calls.refresh++},refreshIfRead(){calls.refreshIfRead++},adopt(variables){(globalThis.__libraryAdopted??=[]).push(variables)}}};';
for (const [path, names] of Object.entries(visuals)) {
	mocks.set(
		path,
		`import React from "react"; ${names
			.map(
				name =>
					`export const ${name}=p=>${name === "Dialog" ? "p.open === false ? null :" : ""} React.createElement("${name}",p,...[p.children,p.actions,p.footer].filter(x=>x!==undefined));`
			)
			.join(
				"\n"
			)} ${path.includes("QuestionSettings") ? SETTINGS_HELPERS : ""} ${path.includes("LibraryPanel") ? PANEL_HELPERS : ""}`
	);
}
mocks.set("features/library/useEditorLibrary.ts", LIBRARY_READ);
mocks.set("lib/useMediaQuery.ts", "export const useMediaQuery=()=>true;");
registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `lost-test:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const relative = url.startsWith(src.href) ? url.slice(src.href.length) : url.replace(/^lost-test:/, "");
		if (mocks.has(relative)) return { format: "module", source: mocks.get(relative), shortCircuit: true };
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

const { DraftEditorScreen } = await load("features/forms/DraftEditorScreen.tsx");
const { blankDefinition } = await load("features/forms/starter.ts");
const { UnrecognizedActionError } = await import(
	new URL("../../node_modules/next/dist/client/components/unrecognized-action-error.js", import.meta.url).href
);

const find = (tree, type, predicate = () => true) => tree.root.findAllByType(type).find(node => predicate(node.props));
const textContent = node =>
	typeof node === "string"
		? node
		: Array.isArray(node)
			? node.map(textContent).join(" ")
			: (node?.children?.map(textContent).join(" ") ?? "");
const button = (tree, label) => find(tree, "Button", props => [props.children].flat().join("") === label);
const said = tree => textContent(tree.toJSON()).replace(/\s+/g, " ");

const COULD_NOT_CONFIRM =
	"Activity Maps could not confirm the save. Your wording is still here. Save again when you are connected.";

/** Where a library copy came from: saving a draft that holds one can change the library's usage counts. */
const SOURCE_TAG = {
	variableId: "7e750000-0000-4000-8000-000000000001",
	level: "universal",
	code: "Age1",
	copiedRevision: 1,
	copiedAt: "2026-12-01T15:00:00.000Z",
	edited: false
};
/** The editor's library read, as the stub above records it. */
const libraryReads = () => globalThis.__libraryReads;

async function openEditor({ copied = false } = {}) {
	const definition = blankDefinition("check", "Check");
	if (copied) definition.questions[0] = { ...definition.questions[0], librarySource: SOURCE_TAG };
	globalThis.__libraryReads = { ensure: 0, refresh: 0, refreshIfRead: 0 };
	lost.server = { etag: "e1", state: "draft", definition: JSON.parse(JSON.stringify(definition)) };
	lost.toasts = [];
	lost.left = 0;
	lost.reads = 0;
	lost.rejectNext = null;
	lost.refuseNext = null;
	lost.leavingTo = null;
	lost.hold = null;
	let editor;
	await act(async () => {
		editor = create(
			React.createElement(DraftEditorScreen, {
				org: "org",
				project: "project",
				version: { code: "check-v1", etag: "e1", state: "draft", formCode: "check", formName: "Check" },
				definition,
				base: null,
				baseProblem: null,
				canManage: true,
				collector: { plan: null, siteName: "", zoneId: null, zoneName: null, mapVersion: null }
			})
		);
	});
	return {
		editor,
		edit: label => act(async () => find(editor, "QuestionSettings").props.onChange({ label })),
		save: () => act(async () => button(editor, "Save draft").props.onClick()),
		label: () => find(editor, "QuestionSettings").props.question.label,
		unsaved: () => find(editor, "Island", props => props.title === "Questions").props.meta === "Unsaved changes",
		stored: () => lost.server.definition.questions[0].label
	};
}

test("a save whose reply is lost keeps the editor and the wording, and never says nothing was saved", async () => {
	const { editor, edit, save, label, stored, unsaved } = await openEditor();
	await edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await save();
	assert.equal(label(), "My wording", "the typed wording is still in the editor");
	assert.match(said(editor), new RegExp(COULD_NOT_CONFIRM));
	assert.doesNotMatch(said(editor), /Nothing was saved/);
	assert.ok(unsaved());
	assert.ok(!button(editor, "Save draft").props.disabled, "the edit can be saved again");
	assert.equal(stored(), "My wording", "the server did commit it");
	assert.equal(lost.reads, 0, "nothing is read back until a later refusal needs it");
	await act(async () => editor.unmount());
});

test("its second Save meets a conflict, reads the draft back, and reports the earlier save because the wording matches", async () => {
	const { editor, edit, save, label, unsaved } = await openEditor();
	await edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await save();
	await save();
	assert.equal(lost.reads, 1);
	assert.deepEqual(
		lost.toasts.map(toast => toast.title),
		["Your earlier save went through."]
	);
	assert.doesNotMatch(said(editor), /This draft changed|could not confirm/);
	assert.ok(!unsaved());
	assert.equal(label(), "My wording");
	assert.equal(button(editor, "Save draft").props.disabled, true);
	await act(async () => editor.unmount());
});

test("another manager's save in between ends in the conflict choice with this page's wording kept", async () => {
	const { editor, edit, save, label, stored, unsaved } = await openEditor();
	await edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await save();
	// The other manager saves on top of the lost one, with the etag they read.
	lost.server.definition = {
		...lost.server.definition,
		questions: [{ ...lost.server.definition.questions[0], label: "Theirs" }]
	};
	lost.server.etag = "e9";
	await save();
	assert.equal(lost.reads, 1);
	assert.deepEqual(lost.toasts, [], "no earlier save is reported");
	assert.match(said(editor), /This draft changed/);
	assert.ok(button(editor, "Open latest draft"));
	assert.equal(label(), "My wording", "this page's wording is kept");
	assert.equal(stored(), "Theirs", "nothing was written over theirs");
	assert.equal(button(editor, "Save draft").props.disabled, true, "Save waits for the reload");
	assert.ok(unsaved());
	await act(async () => editor.unmount());
});

test("a page older than the server's build says nothing was saved, copy and reload, and reads nothing back later", async () => {
	const { editor, edit, save, label } = await openEditor();
	await edit("My wording");
	lost.rejectNext = new UnrecognizedActionError('Server Action "40ab" was not found');
	// The fake server commits before it throws; a real unrecognised action never reaches it, so undo that.
	const before = JSON.parse(JSON.stringify(lost.server));
	await save();
	lost.server = before;
	assert.match(
		said(editor),
		/Activity Maps was updated while this page was open\. Nothing was saved\. Copy your wording, reload, then paste and save\./
	);
	assert.equal(label(), "My wording");
	// A later conflict is a plain conflict: the action did not run, so there is no earlier save to look for.
	lost.server.etag = "e9";
	await save();
	assert.equal(lost.reads, 0);
	assert.match(said(editor), /This draft changed/);
	await act(async () => editor.unmount());
});

test("the proxy's signed-out reply says so, and the wording stays", async () => {
	const { editor, edit, save, label } = await openEditor();
	await edit("My wording");
	lost.server.etag = "e1";
	lost.rejectNext = new Error("Signed out");
	await save();
	assert.match(said(editor), /You were signed out\. Nothing was saved\. Your wording is still here\./);
	assert.equal(label(), "My wording");
	await act(async () => editor.unmount());
});

test("Save and leave after a lost reply leaves only when nothing was typed since that save", async () => {
	// Nothing typed since: the draft holds exactly what is on screen, so leaving is right.
	let page = await openEditor();
	lost.leavingTo = "/o/org/p/project/forms";
	await page.edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await page.save();
	await act(async () => button(page.editor, "Save and leave").props.onClick());
	assert.equal(lost.left, 1);
	assert.ok(!page.unsaved());
	await act(async () => page.editor.unmount());

	// Typed on top of the lost save: the draft holds the older wording, so the page stays with the newer.
	page = await openEditor();
	lost.leavingTo = "/o/org/p/project/forms";
	await page.edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await page.save();
	await page.edit("My wording, edited");
	await act(async () => button(page.editor, "Save and leave").props.onClick());
	assert.equal(lost.left, 0, "the later edit is not saved, so the page does not leave");
	assert.equal(page.label(), "My wording, edited");
	assert.ok(page.unsaved());
	await act(async () => page.editor.unmount());
});

test("a lost save that landed while newer edits were typed says both, and keeps the newer edits unsaved", async () => {
	const { editor, edit, save, label, unsaved } = await openEditor();
	await edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await save();
	await edit("My wording, edited");
	await save();
	assert.equal(lost.reads, 1);
	assert.equal(lost.toasts.length, 1);
	assert.equal(lost.toasts[0].title, "Your earlier save went through.");
	assert.equal(lost.toasts[0].description, "Your newer edits are not saved yet.");
	assert.notEqual(lost.toasts[0].tone, "saved");
	assert.equal(label(), "My wording, edited");
	assert.ok(unsaved());
	assert.ok(!button(editor, "Save draft").props.disabled, "the newer edits can be saved");
	await act(async () => editor.unmount());
});

/** Save and leave is pressed after a lost reply and held in flight; "Keep editing" closes the dialog meanwhile. */
async function leaveThenKeepEditing(typeMore) {
	const page = await openEditor();
	lost.leavingTo = "/o/org/p/project/forms";
	await page.edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await page.save();
	let release;
	lost.hold = new Promise(resolve => (release = resolve));
	await act(async () => button(page.editor, "Save and leave").props.onClick());
	await act(async () => find(page.editor, "Dialog").props.onOpenChange(false));
	if (typeMore) await page.edit("My wording, and more");
	lost.hold = null;
	await act(async () => {
		release();
		await new Promise(resolve => setTimeout(resolve, 0));
	});
	return page;
}

test("Keep editing while Save and leave is in flight, then typing more: the read-back neither leaves nor loses the newer wording", async () => {
	const page = await leaveThenKeepEditing(true);
	assert.equal(lost.reads, 1);
	assert.equal(lost.left, 0, "the cancelled leave is honoured");
	assert.equal(page.label(), "My wording, and more");
	assert.ok(page.unsaved());
	assert.equal(lost.toasts.at(-1).title, "Your earlier save went through.");
	assert.equal(lost.toasts.at(-1).description, "Your newer edits are not saved yet.");
	await act(async () => page.editor.unmount());
});

test("Keep editing while Save and leave is in flight, with nothing typed: the cancelled leave is still honoured", async () => {
	const page = await leaveThenKeepEditing(false);
	assert.equal(lost.reads, 1);
	assert.equal(lost.left, 0);
	assert.ok(!page.unsaved());
	assert.equal(lost.toasts.at(-1).description, "version check-v1 has the wording you saved.".replace("version ", ""));
	await act(async () => page.editor.unmount());
});

/** An ordinary Save and leave (no lost reply) held in flight; Keep editing closes the dialog meanwhile. */
async function plainLeaveThenKeepEditing(typeMore) {
	const page = await openEditor();
	lost.leavingTo = "/o/org/p/project/forms";
	await page.edit("My wording");
	let release;
	lost.hold = new Promise(resolve => (release = resolve));
	await act(async () => button(page.editor, "Save and leave").props.onClick());
	await act(async () => find(page.editor, "Dialog").props.onOpenChange(false));
	if (typeMore) await page.edit("My wording, and more");
	lost.hold = null;
	await act(async () => {
		release();
		await new Promise(resolve => setTimeout(resolve, 0));
	});
	return page;
}

test("an ordinary Save and leave cancelled with Keep editing and more typed neither leaves nor claims the newer wording", async () => {
	const page = await plainLeaveThenKeepEditing(true);
	assert.equal(lost.left, 0);
	assert.equal(page.label(), "My wording, and more");
	assert.ok(page.unsaved());
	assert.equal(lost.toasts.at(-1).description, "Your newer edits are not saved yet.");
	await act(async () => page.editor.unmount());
});

test("an ordinary Save and leave cancelled with Keep editing stays on the page", async () => {
	const page = await plainLeaveThenKeepEditing(false);
	assert.equal(lost.left, 0);
	assert.ok(!page.unsaved());
	await act(async () => page.editor.unmount());
});

/* ── The library's usage counts after a save (LIBRARY-UI.md 5.2) ───────────── */

test("saving a draft that holds a library copy reads the library again, once", async () => {
	const { editor, edit, save } = await openEditor({ copied: true });
	assert.ok(libraryReads().ensure > 0, "showing the copy reads the library");
	await edit("My wording");
	await save();
	assert.equal(lost.toasts.at(-1).title, "Draft saved");
	assert.equal(libraryReads().refreshIfRead, 1);
	await act(async () => editor.unmount());
});

test("a lost save of a library copy reads nothing until the read-back confirms it, then reads the library once", async () => {
	const { editor, edit, save } = await openEditor({ copied: true });
	await edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await save();
	assert.equal(libraryReads().refreshIfRead, 0, "the page cannot know the counts changed");
	await save();
	assert.equal(lost.reads, 1);
	assert.equal(lost.toasts.at(-1).title, "Your earlier save went through.");
	assert.equal(libraryReads().refreshIfRead, 1);
	await act(async () => editor.unmount());
});

test("a plain conflict with no earlier save in doubt reads no library", async () => {
	const { editor, edit, save } = await openEditor({ copied: true });
	await edit("My wording");
	lost.server.etag = "e9";
	await save();
	assert.equal(lost.reads, 0);
	assert.match(said(editor), /This draft changed/);
	assert.equal(libraryReads().refreshIfRead, 0);
	await act(async () => editor.unmount());
});

test("a save refused for the draft's own problems reads no library", async () => {
	const { editor, edit, save, unsaved } = await openEditor({ copied: true });
	await edit("My wording");
	lost.refuseNext = { status: "failed", message: "Nothing was saved. Fix the questions marked below." };
	await save();
	assert.match(said(editor), /Nothing was saved\. Fix the questions marked below\./);
	assert.ok(unsaved());
	assert.equal(libraryReads().refreshIfRead, 0, "nothing was stored, so no count changed");
	await act(async () => editor.unmount());
});

test("a read-back that finds another manager's version reads no library", async () => {
	const { editor, edit, save } = await openEditor({ copied: true });
	await edit("My wording");
	lost.rejectNext = new TypeError("Failed to fetch");
	await save();
	lost.server.definition = {
		...lost.server.definition,
		questions: [{ ...lost.server.definition.questions[0], label: "Theirs" }]
	};
	lost.server.etag = "e9";
	await save();
	assert.equal(lost.reads, 1);
	assert.deepEqual(lost.toasts, [], "no earlier save is reported");
	assert.match(said(editor), /This draft changed/);
	assert.equal(libraryReads().refreshIfRead, 0, "this page cannot say what the stored draft changed");
	await act(async () => editor.unmount());
});

test("a lost save that added a copy since removed reads the library once its read-back confirms it", async () => {
	const { editor, save } = await openEditor();
	// A question this page adds and tags as a copy, the way the panel's addition would arrive.
	await act(async () => find(editor, "AddQuestionDialog").props.onAdd("Child's age", "text"));
	await act(async () => find(editor, "QuestionSettings").props.onChange({ librarySource: SOURCE_TAG }));
	lost.rejectNext = new TypeError("Failed to fetch");
	await save();
	assert.equal(lost.server.definition.questions.length, 2, "the lost save stored the copy");
	assert.equal(libraryReads().refreshIfRead, 0);
	// Removed before the next Save: neither that Save nor the last confirmed draft holds a copy now.
	await act(async () => find(editor, "QuestionSettings").props.onRemove());
	await save();
	assert.equal(lost.reads, 1);
	assert.deepEqual(
		lost.toasts.map(toast => [toast.title, toast.description]),
		[["Your earlier save went through.", "Your newer edits are not saved yet."]]
	);
	assert.equal(libraryReads().refreshIfRead, 1, "the stored draft holds the copy, so its count changed");
	await act(async () => editor.unmount());
});

test("saving a draft with no library copy reads no library", async () => {
	const { editor, edit, save } = await openEditor();
	await edit("My wording");
	await save();
	assert.equal(lost.toasts.at(-1).title, "Draft saved");
	assert.deepEqual(libraryReads(), { ensure: 0, refresh: 0, refreshIfRead: 0 });
	await act(async () => editor.unmount());
});

test("Save to library is offered for an unlinked question, and its answer links it and leaves the draft unsaved", async () => {
	const { editor, save, unsaved } = await openEditor();
	const settings = () => find(editor, "QuestionSettings");
	const slot = settings().props.saveToLibrary;
	assert.ok(slot, "an unlinked question in an editable draft can be saved to the library");
	assert.equal(slot.props.question.id, settings().props.question.id);
	globalThis.__libraryAdopted = [];
	const created = { id: SOURCE_TAG.variableId, code: SOURCE_TAG.code, level: SOURCE_TAG.level, revision: 1 };
	await act(async () =>
		slot.props.onSaved([{ questionId: settings().props.question.id, source: SOURCE_TAG }], [created])
	);
	assert.deepEqual(
		globalThis.__libraryAdopted,
		[[created]],
		"the new variable joins the read on screen before the read again answers"
	);
	assert.deepEqual(settings().props.question.librarySource, SOURCE_TAG);
	assert.ok(unsaved(), "the tag waits for the next Save draft");
	assert.equal(libraryReads().refresh, 1, "the library is read again, so the new source line finds its variable");
	assert.equal(settings().props.saveToLibrary, undefined, "a linked, unedited question offers no second save");
	await save();
	assert.deepEqual(lost.server.definition.questions[0].librarySource, SOURCE_TAG, "Save draft stores the tag");
	await act(async () => editor.unmount());
});

test("a library copy is offered Save to library only once it is edited", async () => {
	const { editor, edit } = await openEditor({ copied: true });
	assert.equal(find(editor, "QuestionSettings").props.saveToLibrary, undefined);
	await edit("My wording");
	assert.ok(find(editor, "QuestionSettings").props.saveToLibrary);
	await act(async () => editor.unmount());
});

test("a library save whose reply was lost is kept for its question until it is settled, linked or removed", async () => {
	const { editor } = await openEditor();
	const settings = () => find(editor, "QuestionSettings").props;
	const slot = () => settings().saveToLibrary.props;
	const select = id => act(async () => find(editor, "QuestionList").props.onSelect(id));
	const first = settings().question.id;
	await act(async () => find(editor, "AddQuestionDialog").props.onAdd("Another question", "one"));
	const other = settings().question.id;
	assert.notEqual(other, first);

	const lostSave = question => ({ items: [], plan: { kind: "plain", question }, since: null, ids: new Map() });
	await select(first);
	assert.equal(slot().lost, null);
	const mine = lostSave(settings().question);
	await act(async () => slot().onLost(mine));
	await select(other);
	assert.equal(slot().lost, null, "each question has its own");
	const theirs = lostSave(settings().question);
	await act(async () => slot().onLost(theirs));
	await select(first);
	assert.equal(slot().lost, mine, "still there after another question was on screen");

	// It follows its question to a new ID, and is not found under the old one.
	await act(async () => assert.equal(settings().onRename("renamed_here"), null));
	assert.equal(settings().question.id, "renamed_here");
	assert.equal(slot().lost.plan, mine.plan);
	assert.deepEqual([...slot().lost.ids], [[first, "renamed_here"]]);

	// Settled by the dialog, it is dropped; the other question's stays.
	const followed = slot().lost;
	await act(async () => slot().onLost(null));
	assert.equal(slot().lost, null);
	await act(async () => slot().onLost(followed));

	// Linked: nothing is left to check, even once the copy is edited and can be saved again.
	await act(async () => slot().onSaved([{ questionId: "renamed_here", source: SOURCE_TAG }], []));
	await act(async () => settings().onChange({ label: "Reworded" }));
	assert.equal(slot().lost, null);

	// Removed: a later question with that ID is not taken for it.
	await select(other);
	assert.equal(slot().lost.plan, theirs.plan);
	await select("renamed_here");
	const { question } = mine.plan;
	const pair = { ...mine, plan: { kind: "parent", question, parent: { ...question, id: other } }, ids: new Map() };
	await act(async () => slot().onLost(pair));
	await select(other);
	await act(async () => settings().onRemove());
	await select("renamed_here");
	assert.equal(slot().lost.ids.get(other), null, "a pair it was the parent of no longer names it");
	await act(async () => slot().onLost(null));
	await act(async () => assert.equal(settings().onRename(other), null));
	assert.equal(slot().lost, null);
	await act(async () => editor.unmount());
});
