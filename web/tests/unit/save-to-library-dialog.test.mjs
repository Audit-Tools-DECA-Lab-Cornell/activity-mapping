import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { act, create } from "react-test-renderer";
import ts from "typescript";

import { uuid } from "./fixtures.mjs";
import { draft, entry, library, NOW, question, SITE, sourceTag, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * Save to library (WEB-66, LIBRARY-UI.md 5.3) as the dialog runs it, with the real plan, settings, level and
 * refusal rules, and only the Server Action, the router, the toast and Contour's look replaced. Each create
 * call waits until the test answers it (as in library-editor-read.test.mjs), so a test chooses whether the
 * API saved, refused, or never answered. The editor's library read is a prop the test sets.
 */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = new URL("../../src/", import.meta.url);
const run = { calls: [], toasts: [], pushes: [], focused: [] };
globalThis.__saveTest = run;
// The page's focus, as far as the dialog asks for it by id.
globalThis.document = { getElementById: id => ({ focus: () => run.focused.push(id) }) };
const createNodeMock = () => ({ querySelector: () => ({ focus: () => run.focused.push("level") }) });

const unrecognized = new URL(
	"../../node_modules/next/dist/client/components/unrecognized-action-error.js",
	import.meta.url
).href;
const element = name =>
	name === "Dialog"
		? // The trigger is always there; the content only while open, as Radix renders it.
			`export const Dialog=p=>React.createElement("Dialog",p,p.trigger,...(p.open===false?[]:[p.children,p.footer]));`
		: name === "Note"
			? `export const Note=p=>React.createElement("Note",p,p.title,p.children);`
			: `export const ${name}=p=>React.createElement("${name}",p,p.children);`;
const contour = {
	Button: ["Button", "ButtonLink"],
	Checkbox: ["Checkbox"],
	Dialog: ["Dialog", "DialogClose"],
	FactsList: ["FactsList"],
	Field: ["Field"],
	Icon: ["Icon"],
	IconButton: ["IconButton"],
	Menu: ["Menu", "MenuTrigger", "MenuContent", "MenuItem", "MenuRadioGroup", "MenuRadioItem"],
	Note: ["Note"],
	RadioRows: ["RadioRows"],
	ScreenState: ["ScreenState"],
	Select: ["Select"],
	StateBadge: ["StateBadge"],
	TextInput: ["TextInput"],
	TextLink: ["TextLink"]
};
const mocks = new Map([
	[
		"next/navigation",
		`export const useRouter=()=>({push:p=>globalThis.__saveTest.pushes.push(p)});
		export { unstable_isUnrecognizedActionError } from ${JSON.stringify(unrecognized)};`
	],
	["components/contour/Toast.tsx", "export const useToast=()=>t=>globalThis.__saveTest.toasts.push(t);"],
	[
		"features/library/actions.ts",
		"export const createVariablesAction=input=>new Promise((resolve,reject)=>globalThis.__saveTest.calls.push({input,resolve,reject}));"
	]
]);
for (const [name, names] of Object.entries(contour))
	mocks.set(`components/contour/${name}.tsx`, `import React from "react"; ${names.map(element).join(" ")}`);
registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `save-test:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const relative = url.startsWith(src.href) ? url.slice(src.href.length) : url.replace(/^save-test:/, "");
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

const { SaveToLibraryDialog } = await load("features/library/SaveToLibraryDialog.tsx");
const { removeFromLostSaves, renameInLostSaves, withLostSave } = await load("features/library/save-plan.ts");
const { variableHref } = await load("features/library/source.ts");
const { UnrecognizedActionError } = await import(unrecognized);

/* ── The draft and the library ───────────────────────────────────────────── */

const yesNo = (id, act, label, extra = {}) => question(id, act, { kind: "one", label, extra });
const PLAY = yesNo("play_kind", "Play", "Play kind");
const OTHER = yesNo("other_kind", "Play", "Other kind");
const NOTES = question("notes", "Record", { label: "Notes" });
/** A display rule on the untagged Play kind. */
const CLIMB = question("climb", "Child", {
	label: "Climbing height",
	extra: { dependsOn: { kind: "equals", question: "play_kind", option: "yes" } }
});
/** Answers that follow the untagged Play kind. */
const SUBTYPE = yesNo("subtype", "Play", "Play subtype", {
	options: undefined,
	dynamicFrom: {
		question: "play_kind",
		sets: {
			yes: { code: "yes_kinds", exportColumn: "subtype", label: "Yes", options: [{ code: "a", label: "A" }] }
		}
	}
});
/** A rule on two questions that are not in a library. */
const BOTH = question("both", "Child", {
	label: "Both",
	extra: {
		dependsOn: {
			kind: "all",
			of: [
				{ kind: "equals", question: "play_kind", option: "yes" },
				{ kind: "equals", question: "other_kind", option: "yes" }
			]
		}
	}
});
const DIGIT = question("2nd_visit", "Record", { label: "Second visit" });
const FORM = draft([PLAY, OTHER, CLIMB, SUBTYPE, BOTH, NOTES, DIGIT]);

const projectVariable = (n, code, more = {}) =>
	variable(
		uuid(n),
		code,
		{ label: `${code} label`, exportColumn: code, kind: "text" },
		{ level: "project", ...more }
	);
/** Play kind as a Project variable, for a parent that is already linked. */
const PROJECT_PLAY = variable(
	uuid(450),
	"PlayKind1",
	{
		label: "Play kind",
		exportColumn: "play_kind",
		kind: "one",
		options: [
			{ code: "yes", label: "Yes" },
			{ code: "no", label: "No" }
		]
	},
	{ level: "project" }
);
const TAKEN_NOTES = projectVariable(460, "notes", { group: "Site specifics" });
const READ = library([projectVariable(470, "Other1", { group: "Site specifics" })], [SITE]);
const done = read => ({ status: "done", library: read });

/** A create's answer row, as the API returns it. */
const createdRow = (key, n, code, revision = 1) => ({
	client_key: key,
	variable: {
		...projectVariable(n, code),
		revision,
		etag: `"library-variable:${uuid(n)}:${revision}"`,
		created_at: NOW,
		updated_at: NOW
	}
});
const refusal = (more = {}) => ({
	status: "failed",
	outcome: "refused",
	httpStatus: 409,
	code: "library_code_conflict",
	message: "Refused.",
	fields: {},
	issues: [],
	blockers: null,
	codeConflict: null,
	...more
});
const UNCONFIRMED = refusal({
	outcome: "unconfirmed",
	httpStatus: 503,
	code: "unavailable",
	message: "Activity Maps could not confirm the change. Reload the page to check before you try again."
});

/* ── Driving the dialog ───────────────────────────────────────────────────── */

const text = node =>
	(typeof node === "string" ? node : (node?.children ?? []).map(text).join(" ")).replace(/\s+/g, " ").trim();
const label = node => [node.props.children].flat(Infinity).join("");

/** What the editor does for the dialog: keeps lost saves by question, and a dialog only for the one on screen. */
let setSaves;
function Editor(props) {
	const [saves, set] = React.useState(new Map());
	setSaves = set;
	const { id } = props.question;
	return React.createElement(SaveToLibraryDialog, {
		...props,
		key: id,
		lost: saves.get(id) ?? null,
		onLost: lost => set(current => withLostSave(current, id, lost))
	});
}

/** The dialog for one question of `raw`, opened. `view.state` holds what the editor saw. */
async function openDialog({ raw = FORM, id = "notes", load = done(READ), canManageOrganization = false } = {}) {
	// React counts every unanswered action as one, so what an earlier test left open is answered first.
	await act(async () => run.calls.forEach(call => call.reject(new Error("Signed out"))));
	run.calls.length = 0;
	run.toasts.length = 0;
	run.pushes.length = 0;
	run.focused.length = 0;
	const state = { load, ensure: [], refresh: 0, saved: [], focusAfterSave: 0 };
	let form = raw;
	const props = () => ({
		org: "org",
		project: "proj",
		raw: form,
		question: form.questions.find(candidate => candidate.id === id),
		library: {
			load: state.load,
			ensure: options => state.ensure.push(options),
			refresh: () => state.refresh++
		},
		canManageOrganization,
		timeZone: "UTC",
		onSaved: tags => state.saved.push(tags),
		focusAfterSave: () => state.focusAfterSave++
	});
	let tree;
	await act(async () => {
		tree = create(React.createElement(Editor, props()), { createNodeMock });
	});
	const root = () => tree.root;
	const field = name => root().findAll(node => node.type === "Field" && node.props.label === name)[0];
	const buttons = () => root().findAllByType("Button");
	const view = {
		state,
		dialog: () => root().findByType("Dialog"),
		// Text runs are joined with spaces, so punctuation after a name is pulled back.
		said: () => text(root().findByType("Dialog")).replace(/ ([,.])/g, "$1"),
		field,
		error: name => field(name)?.props.error,
		value: name => field(name).findByType("TextInput").props.value,
		type: (name, value) =>
			act(async () => field(name).findByType("TextInput").props.onChange({ target: { value } })),
		level: () => root().findByType("RadioRows"),
		choose: value => act(async () => view.level().props.onValueChange(value)),
		box: words => root().findAll(node => node.type === "Checkbox" && label(node).startsWith(words))[0],
		tick: (words, on) => act(async () => view.box(words).props.onCheckedChange(on)),
		button: words => buttons().find(node => label(node) === words),
		press: words => act(async () => view.button(words).props.onClick()),
		submitButton: () => buttons().find(node => node.props.type === "submit"),
		submit: () =>
			act(async () =>
				root()
					.findByType("form")
					.props.onSubmit({ preventDefault() {} })
			),
		answer: result => act(async () => run.calls.at(-1).resolve(result)),
		reject: error => act(async () => run.calls.at(-1).reject(error)),
		setLoad: async next => {
			state.load = next;
			await act(async () => tree.update(React.createElement(Editor, props())));
		},
		/** Closes the dialog, changes the question in the form when `patch` is given, and opens it again. */
		reopen: async patch => {
			await act(async () => view.dialog().props.onOpenChange(false));
			if (patch)
				form = {
					...form,
					questions: form.questions.map(item => (item.id === id ? { ...item, ...patch } : item))
				};
			await act(async () => tree.update(React.createElement(Editor, props())));
			await act(async () => view.dialog().props.onOpenChange(true));
		},
		/** Chooses another question in the list, which takes this one's settings and their dialog away. */
		select: async next => {
			await act(async () => view.dialog().props.onOpenChange(false));
			id = next;
			await act(async () => tree.update(React.createElement(Editor, props())));
		},
		/** Gives a question a new ID, as Question ID does. */
		rename: async (from, to) => {
			form = {
				...form,
				questions: form.questions.map(item => (item.id === from ? { ...item, id: to } : item))
			};
			if (id === from) id = to;
			await act(async () => {
				setSaves(current => renameInLostSaves(current, from, to));
				tree.update(React.createElement(Editor, props()));
			});
		},
		/** Removes a question that is not on screen, then puts `added` in the form. */
		remove: async (gone, added) => {
			form = {
				...form,
				questions: [...form.questions.filter(item => item.id !== gone), ...(added ? [added] : [])]
			};
			await act(async () => {
				setSaves(current => removeFromLostSaves(current, gone));
				tree.update(React.createElement(Editor, props()));
			});
		},
		open: () => act(async () => view.dialog().props.onOpenChange(true)),
		close: () => act(async () => tree.unmount())
	};
	await act(async () => view.dialog().props.onOpenChange(true));
	return view;
}

/* ── Level ────────────────────────────────────────────────────────────────── */

test("Project is the default, each site is offered by name, and Organization only to owners and admins", async () => {
	const manager = await openDialog();
	assert.equal(manager.level().props.value, "project");
	assert.deepEqual(
		manager.level().props.options.map(option => [option.value, option.label]),
		[
			["project", "Project"],
			[`site-${SITE.id}`, "Site · Fall Creek"]
		]
	);
	assert.deepEqual(manager.state.ensure, [{ retry: true }], "opening reads the library if it is not read yet");
	await manager.close();

	const owner = await openDialog({ canManageOrganization: true });
	assert.deepEqual(
		owner.level().props.options.map(option => option.value),
		["project", `site-${SITE.id}`, "organization"]
	);
	await owner.close();
});

test("while the library is read nothing can be sent, and a failed read says so and reads again", async () => {
	const view = await openDialog({ load: { status: "loading" } });
	assert.match(view.said(), /Checking the library…/);
	assert.equal(view.submitButton(), undefined, "no Save until the library is read");
	assert.equal(view.field("Code"), undefined);

	await view.setLoad({
		status: "failed",
		failure: { code: "unavailable", kind: "retry", message: "The library did not answer." }
	});
	assert.match(view.said(), /Couldn't check the library\. The library did not answer\./);
	assert.equal(view.submitButton(), undefined);
	await view.press("Try again");
	assert.equal(view.state.refresh, 1);
	await view.close();
});

/* ── Code ─────────────────────────────────────────────────────────────────── */

test("a code already on the chosen level is refused before anything is sent, in the API's words", async () => {
	const view = await openDialog({ load: done(library([TAKEN_NOTES], [SITE])) });
	assert.equal(view.value("Code"), "notes", "prefilled from the question");
	assert.equal(view.error("Code"), "notes is already a code in the Project library. Choose another code.");
	await view.type("Group", "Site specifics");
	await view.submit();
	assert.equal(run.calls.length, 0);
	assert.ok(run.focused.at(-1).endsWith("-code"), "focus goes to the code");

	// The site's library is another library: the same code is free there.
	await view.choose(`site-${SITE.id}`);
	assert.equal(view.error("Code"), undefined);
	await view.close();
});

test("a code the library cannot take, and a missing group, are said beside their fields and nothing is sent", async () => {
	const view = await openDialog({ id: "2nd_visit" });
	assert.equal(view.error("Code"), "Start with a letter, then use letters, digits, - or _ (up to 100).");
	assert.equal(view.value("Data column"), "2nd_visit", "the data column is the question's ID");
	await view.submit();
	assert.equal(run.calls.length, 0);
	assert.equal(view.error("Group"), "Use 1 to 100 characters.");
	assert.equal(view.field("Group").props.hint, undefined, "the error replaces the hint");
	assert.ok(run.focused.at(-1).endsWith("-group"), "the first field asked comes first");
	await view.close();
});

/* ── Saving ───────────────────────────────────────────────────────────────── */

test("a dependent question offers its parent; both go in one request, and the tags follow the rows' names", async () => {
	const view = await openDialog({ id: "climb" });
	assert.equal(view.box("Also save Play kind").props.checked, true, "ticked by default");
	assert.equal(view.value("Code for Play kind"), "play_kind");
	await view.type("Group", "Site specifics");
	await view.submit();

	assert.equal(run.calls.length, 1);
	const { scope, items } = run.calls[0].input;
	assert.deepEqual(scope, { kind: "project", org: "org", project: "proj" });
	assert.deepEqual(
		items.map(item => [item.client_key, item.code, item.level, item.group, item.section]),
		[
			["parent", "play_kind", "project", "Site specifics", "Play"],
			["question", "climb", "project", "Site specifics", "Child"]
		]
	);
	assert.ok(
		items.every(item => !("site_id" in item)),
		"no site for a Project variable"
	);
	assert.equal(items[1].settings.dependsOn.question, "new:parent", "the rule names the parent sent with it");
	assert.equal(items[1].settings.exportColumn, "climb");

	// The answer lists the rows the other way round; each tag still goes to its own question.
	await view.answer({
		status: "done",
		created: [createdRow("question", 601, "climb", 1), createdRow("parent", 602, "play_kind", 1)]
	});
	assert.equal(view.state.saved.length, 1);
	assert.deepEqual(
		view.state.saved[0].map(tag => [tag.questionId, tag.source.variableId, tag.source.code, tag.source.edited]),
		[
			["climb", uuid(601), "climb", false],
			["play_kind", uuid(602), "play_kind", false]
		]
	);
	assert.equal(view.dialog().props.open, false, "the dialog closes");
	const [toast] = run.toasts;
	assert.equal(toast.title, "climb and play_kind are in the Project library");
	assert.match(toast.description, /Save the draft to keep their source tags/);
	assert.equal(toast.action.label, "Open climb");
	toast.action.onClick();
	assert.deepEqual(run.pushes, [variableHref("org", "proj", uuid(601))]);
	await view.close();
});

test("unticking the parent saves the question alone, without its display rule, and says so first", async () => {
	const view = await openDialog({ id: "climb" });
	await view.tick("Also save Play kind", false);
	assert.match(view.said(), /This question will be saved without its display rule\./);
	assert.equal(view.field("Code for Play kind"), undefined);
	await view.type("Group", "Site specifics");
	await view.submit();
	const { items } = run.calls[0].input;
	assert.deepEqual(
		items.map(item => item.client_key),
		["question"]
	);
	assert.equal(items[0].settings.dependsOn, undefined);
	await view.close();
});

test("answers that follow an unsaved question take it along: no box to untick", async () => {
	const view = await openDialog({ id: "subtype" });
	assert.equal(view.box("Also save"), undefined);
	assert.match(view.said(), /Its answers follow Play kind, so Play kind is saved with it\./);
	await view.type("Group", "Play");
	await view.submit();
	const { items } = run.calls[0].input;
	assert.deepEqual(
		items.map(item => item.client_key),
		["parent", "question"]
	);
	assert.equal(items[1].settings.dynamicFrom.question, "new:parent");
	await view.close();
});

test("a rule on two unsaved questions is told to save one first, and leaves its rule behind only when ticked", async () => {
	const view = await openDialog({ id: "both" });
	assert.match(view.said(), /Save Play kind to the library first/);
	await view.type("Group", "Play");
	await view.submit();
	assert.equal(run.calls.length, 0, "nothing is sent until the rule is given up");
	assert.match(view.said(), /Save Play kind first, or tick this to save the question without its display rule\./);
	assert.ok(run.focused.at(-1).endsWith("-drop"));

	await view.tick("Save this question without its display rule", true);
	await view.submit();
	assert.equal(run.calls.length, 1);
	assert.equal(run.calls[0].input.items[0].settings.dependsOn, undefined);
	await view.close();
});

test("a parent in the Project library refuses Organization and offers Project", async () => {
	const linked = draft([yesNo("play_kind", "Play", "Play kind", { librarySource: sourceTag(PROJECT_PLAY) }), CLIMB]);
	const view = await openDialog({
		raw: linked,
		id: "climb",
		load: done(library([PROJECT_PLAY], [SITE])),
		canManageOrganization: true
	});
	await view.choose("organization");
	assert.match(
		view.said(),
		/Play kind is in the Project library, so this question can only be saved to that level or a lower one\./
	);
	await view.type("Group", "Play");
	await view.submit();
	assert.equal(run.calls.length, 0);
	assert.ok(run.focused.at(-1).endsWith("-offer"));

	await view.press("Use Project");
	assert.equal(view.level().props.value, "project");
	assert.equal(view.button("Use Project"), undefined);
	await view.submit();
	assert.equal(
		run.calls[0].input.items[0].settings.dependsOn.question,
		PROJECT_PLAY.id,
		"the linked parent by its id"
	);
	await view.close();
});

test("a library variable the rule needs on the question's own data column is named, and only the rule can give way", async () => {
	// Play kind is linked to a variable whose data column is "climb", the dependent question's ID.
	const clashing = variable(
		uuid(480),
		"PlayKind2",
		{ ...PROJECT_PLAY.settings, exportColumn: "climb" },
		{ level: "project" }
	);
	const linked = draft([yesNo("play_kind", "Play", "Play kind", { librarySource: sourceTag(clashing) }), CLIMB]);
	const view = await openDialog({ raw: linked, id: "climb", load: done(library([clashing], [SITE])) });
	assert.match(view.said(), /This question and PlayKind2 would share the data column climb\./);
	await view.type("Group", "Play");
	await view.submit();
	assert.equal(run.calls.length, 0, "nothing is sent while the columns clash");
	assert.match(view.said(), /or tick this to save the question without its display rule\./);

	await view.tick("Save this question without its display rule", true);
	await view.submit();
	assert.equal(run.calls.length, 1);
	assert.equal(run.calls[0].input.items.length, 1);
	assert.equal(run.calls[0].input.items[0].settings.dependsOn, undefined);
	await view.close();
});

test("a clash its answer list causes cannot be saved at all, so nothing offers to", async () => {
	const clashing = variable(
		uuid(481),
		"PlayKind3",
		{ ...PROJECT_PLAY.settings, exportColumn: "subtype" },
		{ level: "project" }
	);
	const linked = draft([yesNo("play_kind", "Play", "Play kind", { librarySource: sourceTag(clashing) }), SUBTYPE]);
	const view = await openDialog({ raw: linked, id: "subtype", load: done(library([clashing], [SITE])) });
	assert.match(view.said(), /would share the data column subtype/);
	assert.equal(view.box("Save this question without its display rule"), undefined);
	assert.equal(view.submitButton(), undefined, "no Save that cannot act");
	await view.close();
});

/* ── Refusals ─────────────────────────────────────────────────────────────── */

test("a code the API says is taken goes under that code, and every input stays", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	await view.type("Code", "Notes2");
	await view.submit();
	const taken = "Notes2 is already a code in the Project library. Choose another code.";
	await view.answer(
		refusal({
			message: taken,
			codeConflict: { code: "Notes2", level: "project", existing_variable_id: uuid(999) }
		})
	);
	assert.equal(view.error("Code"), taken);
	assert.equal(view.value("Code"), "Notes2");
	assert.equal(view.value("Group"), "Site specifics");
	assert.deepEqual(view.state.saved, []);
	assert.equal(view.dialog().props.open, true);
	await view.close();
});

test("a pair's taken parent code goes under the parent's code, not the question's", async () => {
	const view = await openDialog({ id: "climb" });
	await view.type("Group", "Play");
	await view.submit();
	await view.answer(
		refusal({
			message: "play_kind is already a code in the Project library. Choose another code.",
			codeConflict: { code: "play_kind", level: "project", existing_variable_id: uuid(999) }
		})
	);
	assert.equal(
		view.error("Code for Play kind"),
		"play_kind is already a code in the Project library. Choose another code."
	);
	assert.equal(view.error("Code"), undefined);
	await view.close();
});

test("a refused role says nothing was saved and keeps the inputs", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	await view.submit();
	await view.answer(
		refusal({
			httpStatus: 403,
			code: "role_required",
			message: "You can no longer add variables to this library. Nothing was saved."
		})
	);
	assert.match(view.said(), /You can no longer add variables to this library\. Nothing was saved\./);
	assert.equal(view.value("Group"), "Site specifics");
	assert.equal(view.state.refresh, 0, "a refusal reads nothing again");
	assert.deepEqual(view.state.saved, []);
	await view.close();
});

test("a page older than Activity Maps knows nothing was sent: it says so and links nothing", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	await view.submit();
	await view.reject(new UnrecognizedActionError('Server Action "40ab" was not found'));
	assert.match(view.said(), /was updated while this page was open\. Nothing was saved\./);
	assert.equal(view.state.refresh, 0);
	assert.deepEqual(view.state.saved, []);
	await view.close();
});

/* ── A lost reply ─────────────────────────────────────────────────────────── */

test("a lost reply links nothing until the library is read again and the person links what it lists", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	await view.submit();
	const before = view.state.load;
	await view.reject(new TypeError("Failed to fetch"));
	assert.equal(view.state.refresh, 1, "the library is read again, once");
	assert.equal(run.calls.length, 1, "the create is never sent again");
	assert.match(view.said(), /Activity Maps could not confirm the save\. Checking the library…/);
	assert.equal(view.submitButton(), undefined, "no second save while the check runs");
	assert.doesNotMatch(view.said(), /Nothing was saved/);

	// The read on its way, then its answer: a variable with that code on that level.
	await view.setLoad({ ...before, refreshing: true });
	assert.match(view.said(), /Checking the library…/);
	const found = { ...projectVariable(610, "notes", { revision: 2 }), created_at: NOW };
	await view.setLoad(done(library([entry(found)], [SITE])));
	assert.match(
		view.said(),
		/A variable with this code is in the library\. Check it is the one you saved before you use it\./
	);
	assert.deepEqual(view.state.saved, [], "found is not linked");
	await view.press("Link the question to notes");
	assert.equal(view.state.saved.length, 1);
	assert.deepEqual(view.state.saved[0], [
		{
			questionId: "notes",
			source: {
				variableId: uuid(610),
				level: "project",
				code: "notes",
				copiedRevision: 2,
				copiedAt: view.state.saved[0][0].source.copiedAt,
				edited: false
			}
		}
	]);
	assert.match(view.state.saved[0][0].source.copiedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
	assert.equal(view.dialog().props.open, false);
	await view.close();
});

test("closing after a lost reply keeps it to link later, marked edited when the question changed meanwhile", async () => {
	for (const changed of [false, true]) {
		const view = await openDialog();
		await view.type("Group", "Site specifics");
		await view.submit();
		await view.reject(new TypeError("Failed to fetch"));
		await view.reopen(changed ? { label: "Notes, reworded" } : undefined);
		const found = { ...projectVariable(610, "notes"), created_at: NOW };
		await view.setLoad(done(library([entry(found)], [SITE])));
		assert.equal(view.value("Group"), "Site specifics", "what was typed is still there");
		assert.equal(run.calls.length, 1, "the create is never sent again");
		await view.press("Link the question to notes");
		assert.equal(view.state.saved[0][0].source.variableId, uuid(610));
		assert.equal(view.state.saved[0][0].source.edited, changed);
		await view.close();
	}
});

test("a lost save outlives choosing another question: back on it, the fields and the link are still there", async () => {
	const view = await openDialog({ id: "climb" });
	await view.choose(`site-${SITE.id}`);
	await view.type("Group", "Site specifics");
	await view.type("Code", "Climb9");
	await view.tick("Also save", false);
	await view.submit();
	await view.reject(new TypeError("Failed to fetch"));

	await view.select("notes");
	await view.open();
	assert.equal(view.value("Group"), "", "another question's dialog knows nothing of it");
	assert.doesNotMatch(view.said(), /could not confirm/);
	const found = { ...variable(uuid(630), "Climb9", {}, { level: "site", site_id: SITE.id }), created_at: NOW };
	await view.setLoad(done(library([entry(found)], [SITE])));

	await view.select("climb");
	await view.open();
	assert.equal(view.level().props.value, `site-${SITE.id}`);
	assert.equal(view.value("Group"), "Site specifics");
	assert.equal(view.value("Code"), "Climb9");
	assert.equal(view.box("Also save").props.checked, false);
	assert.equal(run.calls.length, 1, "the create is never sent again");
	await view.press("Link the question to Climb9");
	assert.deepEqual(
		view.state.saved[0].map(tag => [tag.questionId, tag.source.variableId, tag.source.edited]),
		[["climb", uuid(630), false]]
	);

	// Linked, so nothing is left to check.
	await view.select("notes");
	await view.select("climb");
	await view.open();
	assert.doesNotMatch(view.said(), /could not confirm/);
	await view.close();
});

test("a lost save follows its questions' new IDs, and the links say the copies were edited", async () => {
	const view = await openDialog({ id: "climb" });
	await view.type("Group", "Play");
	await view.submit();
	await view.answer(UNCONFIRMED);
	await view.rename("climb", "climb_run");
	await view.rename("play_kind", "kind_a");
	await view.rename("kind_a", "kind_b");
	await view.open();
	await view.setLoad(
		done(library([entry(projectVariable(620, "climb")), entry(projectVariable(621, "play_kind"))], [SITE]))
	);
	await view.press("Link both questions to climb and play_kind");
	// The library's data columns are the old IDs, so neither question is still a plain copy.
	assert.deepEqual(
		view.state.saved[0].map(tag => [tag.questionId, tag.source.variableId, tag.source.edited]).sort(),
		[
			["climb_run", uuid(620), true],
			["kind_b", uuid(621), true]
		]
	);
	await view.close();
});

test("a parent removed since a lost save is not linked, nor is a later question given its ID", async () => {
	for (const reused of [false, true]) {
		const view = await openDialog({ id: "climb" });
		await view.type("Group", "Play");
		await view.submit();
		await view.answer(UNCONFIRMED);
		// The rule goes first, as removing its question asks.
		await view.reopen({ dependsOn: undefined });
		await view.remove("play_kind", reused ? yesNo("play_kind", "Play", "Something else entirely") : undefined);
		await view.setLoad(
			done(library([entry(projectVariable(620, "climb")), entry(projectVariable(621, "play_kind"))], [SITE]))
		);
		assert.equal(Boolean(view.button("Link both questions to climb and play_kind")), false);
		await view.press("Link the question to climb");
		assert.deepEqual(
			view.state.saved[0].map(tag => [tag.questionId, tag.source.variableId]),
			[["climb", uuid(620)]]
		);
		const toast = run.toasts.at(-1);
		assert.equal(toast.title, "climb and play_kind are in the Project library");
		assert.match(toast.description, /to keep its source tag\. The variables stay/);
		await view.close();
	}
});

test("saving again after a lost reply keeps the first save until the second goes through", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	await view.submit();
	await view.reject(new TypeError("Failed to fetch"));
	await view.setLoad(done(READ));
	assert.match(view.said(), /No variable with code notes is in the Project library yet/);

	await view.submit();
	assert.doesNotMatch(view.said(), /could not confirm/, "nothing to link while this one is on its way");
	await view.answer(refusal({ code: "role_required", message: "Only project managers can do this." }));
	assert.match(view.said(), /Only project managers can do this\./);
	assert.match(view.said(), /No variable with code notes is in the Project library yet/, "still there to check");

	await view.submit();
	const reads = view.state.refresh;
	// The first save arrived after that read, so its own code is the one now taken.
	await view.answer(
		refusal({
			message: "notes is already a code in the Project library. Choose another code.",
			codeConflict: { code: "notes", level: "project", existing_variable_id: uuid(610) }
		})
	);
	assert.match(view.error("Code"), /already a code/);
	assert.equal(view.state.refresh, reads + 1, "the library is read again rather than left saying it is not there");
	assert.match(view.said(), /Checking the library…/);
	await view.setLoad(done(library([entry({ ...projectVariable(610, "notes"), created_at: NOW })], [SITE])));
	await view.press("Link the question to notes");
	assert.equal(view.state.saved[0][0].source.variableId, uuid(610));
	assert.equal(run.calls.length, 3);
	await view.close();

	// One that goes through is linked itself, and the first is forgotten.
	const other = await openDialog();
	await other.type("Group", "Site specifics");
	await other.submit();
	await other.reject(new TypeError("Failed to fetch"));
	await other.setLoad(done(READ));
	await other.submit();
	await other.answer({ status: "done", created: [createdRow("question", 611, "notes")] });
	assert.equal(other.state.saved[0][0].source.variableId, uuid(611));
	await other.open();
	assert.doesNotMatch(other.said(), /could not confirm/);
	await other.close();
});

test("the dialog waits for its own save only, not for another action on the page", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	let answerOther;
	await act(async () => React.startTransition(() => new Promise(resolve => (answerOther = resolve))));
	await view.submit();
	assert.equal(run.calls.length, 1);
	assert.equal(view.submitButton().props.busy, true);
	await act(async () => view.dialog().props.onOpenChange(false));
	assert.equal(view.dialog().props.open, true, "a request on its way is answered here");
	await view.answer(refusal({ message: "Only project managers can do this." }));
	assert.equal(view.submitButton().props.busy, false);
	await view.submit();
	assert.equal(run.calls.length, 2, "the next save is sent");
	await view.answer(refusal({ message: "Only project managers can do this." }));
	await act(async () => view.dialog().props.onOpenChange(false));
	assert.equal(view.dialog().props.open, false);
	await act(async () => answerOther());
	await view.close();
});

test("closing without a lost reply starts the next opening afresh", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	await view.reopen();
	assert.equal(view.value("Group"), "");
	await view.close();
});

test("an unconfirmed answer the library does not bear out says so, never 'Nothing was saved', and can check again", async () => {
	const view = await openDialog();
	await view.type("Group", "Site specifics");
	await view.submit();
	await view.answer(UNCONFIRMED);
	assert.equal(view.state.refresh, 1);
	await view.setLoad(done(READ));
	assert.match(
		view.said(),
		/No variable with code notes is in the Project library yet\. Check again before you save again\./
	);
	assert.doesNotMatch(view.said(), /Nothing was saved/);
	assert.equal(view.button("Link the question to notes"), undefined);
	assert.ok(view.submitButton(), "saving again is the person's choice");
	await view.press("Check again");
	assert.equal(view.state.refresh, 2);
	assert.match(view.said(), /Checking the library…/);
	await view.close();
});

test("a pair whose reply was lost offers linking only when both variables are found", async () => {
	const view = await openDialog({ id: "climb" });
	await view.type("Group", "Play");
	await view.submit();
	await view.answer(UNCONFIRMED);
	await view.setLoad(done(library([entry(projectVariable(620, "climb"))], [SITE])));
	assert.match(
		view.said(),
		/Only one of the two variables is in the library\. Check the Library page before you save again\./
	);
	assert.equal(view.button("Link both questions to climb and play_kind"), undefined, "half a pair is never linked");

	await view.press("Check again");
	await view.setLoad(
		done(library([entry(projectVariable(620, "climb")), entry(projectVariable(621, "play_kind"))], [SITE]))
	);
	await view.press("Link both questions to climb and play_kind");
	assert.equal(view.state.saved.length, 1);
	assert.deepEqual(view.state.saved[0].map(tag => [tag.questionId, tag.source.variableId]).sort(), [
		["climb", uuid(620)],
		["play_kind", uuid(621)]
	]);
	await view.close();
});
