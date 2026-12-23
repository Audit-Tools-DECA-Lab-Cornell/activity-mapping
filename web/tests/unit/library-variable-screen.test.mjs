import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { act, create } from "react-test-renderer";
import ts from "typescript";

import { PROJECT, uuid } from "./fixtures.mjs";
import { AGE1, NOW, ORG, SITE, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * A variable's page and the new-variable page (WEB-63, LIBRARY-UI.md 4.3) as people use them, with the real
 * settings, level, refusal and read-back rules. Only the Server Actions, the leave guard, the toast, the collector
 * view and Contour's look are replaced. Each action waits until the test answers it (as in
 * library-editor-read.test.mjs), so a test decides whether the API answered, refused, or the reply was lost.
 */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = new URL("../../src/", import.meta.url);
const run = { calls: [], toasts: [], went: [], left: [], dirty: [], focused: [] };
globalThis.__variableTest = run;
// The settings column's node: asked for its first invalid field when a problem should take focus.
const createNodeMock = () => ({ querySelector: selector => ({ focus: () => run.focused.push(selector) }) });

const unrecognized = new URL(
	"../../node_modules/next/dist/client/components/unrecognized-action-error.js",
	import.meta.url
).href;
const element = name => {
	if (name === "Dialog")
		// The trigger is always there; the rest only while open, as Radix renders it.
		return `export const Dialog=p=>React.createElement("Dialog",p,p.trigger,...(p.open===false?[]:[p.title,p.description,p.children,p.footer]));`;
	if (name === "Note") return `export const Note=p=>React.createElement("Note",p,p.title,p.children);`;
	if (name === "Island") return `export const Island=p=>React.createElement("Island",p,p.title,p.meta,p.children);`;
	return `export const ${name}=p=>React.createElement("${name}",p,p.children);`;
};
const contour = {
	Button: ["Button", "ButtonLink"],
	Checkbox: ["Checkbox"],
	Dialog: ["Dialog", "DialogClose"],
	FactsList: ["FactsList"],
	Field: ["Field"],
	Icon: ["Icon"],
	IconButton: ["IconButton"],
	Island: ["Island"],
	Note: ["Note"],
	RadioRows: ["RadioRows"],
	Select: ["Select"],
	StateBadge: ["StateBadge"],
	TextInput: ["TextInput"],
	TextLink: ["TextLink"]
};
const ACTIONS = {
	readVariableAction: "read",
	replaceVariableAction: "replace",
	deleteVariableAction: "delete",
	createVariablesAction: "create",
	readLibraryAction: "library"
};
const mocks = new Map([
	[
		"next/navigation",
		`export { unstable_isUnrecognizedActionError } from ${JSON.stringify(unrecognized)};
		export const useRouter=()=>({push:href=>globalThis.__variableTest.went.push(href)});
		export const useSearchParams=()=>new URLSearchParams(globalThis.__variableSearch);`
	],
	["components/contour/Toast.tsx", "export const useToast=()=>t=>globalThis.__variableTest.toasts.push(t);"],
	[
		"features/shell/useLeaveGuard.ts",
		// Holds what the person asked to leave for, as the real guard does; `__askToLeave` is the link they followed.
		`import {useEffect,useState} from "react"; import {holdNavigation} from "./navigationGuard.ts";
		export const useLeaveGuard=dirty=>{const t=globalThis.__variableTest; t.dirty.push(dirty);
		const [leavingTo,setLeavingTo]=useState(null); globalThis.__askToLeave=setLeavingTo;
		useEffect(()=>dirty?holdNavigation(setLeavingTo):undefined,[dirty]);
		return {leavingTo,stay:()=>setLeavingTo(null),leave:()=>{t.left.push(leavingTo);setLeavingTo(null);},go:href=>t.went.push(href)};};`
	],
	[
		"features/forms/CollectorPreview.tsx",
		`import React from "react"; export const CollectorPreview=p=>React.createElement("CollectorPreview",p);`
	],
	[
		"features/library/actions.ts",
		Object.entries(ACTIONS)
			.map(
				([name, kind]) =>
					`export const ${name}=input=>new Promise((resolve,reject)=>globalThis.__variableTest.calls.push({kind:"${kind}",input,resolve,reject}));`
			)
			.join("\n")
	]
]);
for (const [name, names] of Object.entries(contour))
	mocks.set(`components/contour/${name}.tsx`, `import React from "react"; ${names.map(element).join(" ")}`);
registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `variable-test:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const relative = url.startsWith(src.href) ? url.slice(src.href.length) : url.replace(/^variable-test:/, "");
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

globalThis.__variableSearch = "";
const { VariableScreen } = await load("features/library/VariableScreen.tsx");
const { NewVariableLink, carriedLevel } = await load("features/library/NewVariableLink.tsx");
const { destinationsFor } = await load("features/library/levels.ts");
const { ADDED_SOURCE } = await load("features/forms/raw.ts");
const { UNCONFIRMED_CHANGE_COPY } = await load("lib/api/errors.ts");

/* ── The library on screen ────────────────────────────────────────────────── */

const ORG_SLUG = "web-acceptance";
const PROJECT_SCOPE = { kind: "project", org: ORG_SLUG, project: "play-study" };
const LIBRARY_HREF = `/o/${ORG_SLUG}/p/play-study/library`;
const VARIABLES_HREF = `${LIBRARY_HREF}/variables`;
const STALE = "This variable changed since you opened it. Reload to see the latest.";
const FIRST_FIELD = 'input:not([type="hidden"]), select, textarea';
const GONE = "This variable is no longer in the library.";
const EDIT_NOTE = "Forms that already use this variable keep their copy. Only future use changes.";

const etag = (id, revision) => `"library-variable:${id}:${revision}"`;
/** A variable as its own page reads it: with the revision a change must name. */
const detailOf = (item, revision = item.revision) => ({
	...item,
	revision,
	etag: etag(item.id, revision),
	created_at: NOW,
	updated_at: NOW
});
const relabel = (item, label) => ({ ...item, settings: { ...item.settings, label } });

const SHADE = variable(
	uuid(500),
	"Shade1",
	{
		label: "Shade over the child",
		exportColumn: "Shade_Child",
		kind: "one",
		options: [
			{ code: "sun", label: "Sun" },
			{ code: "shade", label: "Shade" }
		]
	},
	{ level: "project", group: "Site specifics", section: "Setting", revision: 3 }
);
/** Its display rule needs Shade1. */
const CLIMB = variable(
	uuid(501),
	"Climb2",
	{
		label: "Climbing height",
		exportColumn: "Climb_Height",
		kind: "text",
		dependsOn: { kind: "equals", question: SHADE.id, option: "shade" }
	},
	{ level: "project", group: "Site specifics" }
);
const REST = variable(
	uuid(502),
	"Rest1",
	{ label: "Resting place", exportColumn: "Rest", kind: "text" },
	{ level: "project" }
);
const WEATHER = variable(
	uuid(503),
	"Weather1",
	{ label: "Weather", exportColumn: "Weather", kind: "text" },
	{ level: "organization", group: "Conditions" }
);

const entryOf = (item, canEdit, used = 0) => ({ variable: item, used_in_forms: used, can_edit: canEdit });
const libraryOf = (entries, sites = [SITE]) => ({
	context: { organization_id: ORG, project_id: PROJECT },
	sites,
	variables: entries
});
const linkOf = item => ({
	id: item.id,
	code: item.code,
	label: item.settings.label,
	level: item.level,
	organization_id: item.organization_id,
	project_id: item.project_id,
	site_id: item.site_id
});
const FORM = {
	form_id: uuid(800),
	form_code: "play-survey",
	name: "Play survey",
	project_id: PROJECT,
	project_code: "play-study",
	organization_id: ORG,
	organization_slug: ORG_SLUG,
	versions: [
		{ version_id: uuid(801), version_code: "play-survey-v2", version: 2, state: "draft", title: "Spring round" },
		{ version_id: uuid(802), version_code: "play-survey-v1", version: 1, state: "published", title: null }
	]
};
const usageOf = ({ forms = [], dependents = [], canEdit = true } = {}) => ({
	ok: true,
	data: {
		can_edit: canEdit,
		used_in_forms: forms.length,
		forms,
		templates: [],
		dependent_variables: dependents.map(item => (item.settings ? linkOf(item) : item))
	}
});
const USAGE_FAILED = {
	ok: false,
	failure: { code: "unavailable", kind: "retry", message: "The library did not answer." }
};
const failure = (more = {}) => ({
	status: "failed",
	outcome: "refused",
	httpStatus: 409,
	code: "library_in_use",
	message: "Refused.",
	fields: {},
	issues: [],
	blockers: null,
	codeConflict: null,
	...more
});
const read = (item, usage = usageOf()) => ({ status: "done", detail: item, usage });

const common = {
	scope: PROJECT_SCOPE,
	projectId: PROJECT,
	libraryHref: LIBRARY_HREF,
	variablesHref: VARIABLES_HREF,
	placeName: "Play study",
	timeZone: "UTC",
	captureInstant: NOW,
	observer: { userId: uuid(900), code: "MR" }
};
const editProps = (more = {}) => ({
	...common,
	mode: "edit",
	library: libraryOf([entryOf(SHADE, true)]),
	detail: detailOf(SHADE),
	usage: usageOf(),
	canEdit: true,
	reach: "project",
	...more
});
const createProps = (more = {}) => ({
	...common,
	mode: "create",
	library: libraryOf([entryOf(SHADE, true)]),
	destinations: destinationsFor({ scope: "project", sites: [SITE], canManageOrganization: false }),
	initialDestination: null,
	...more
});

/* ── Driving the page ─────────────────────────────────────────────────────── */

const text = node =>
	(typeof node === "string" ? node : (node?.children ?? []).map(text).join(" ")).replace(/\s+/g, " ").trim();
const label = node => [node.props.children].flat(Infinity).join("");

async function render(props) {
	// React counts every unanswered action as one, so what an earlier test left open is answered first.
	await act(async () => run.calls.forEach(call => call.reject(new Error("Signed out"))));
	for (const list of Object.values(run)) list.length = 0;
	let tree;
	await act(async () => {
		tree = create(React.createElement(VariableScreen, props), { createNodeMock });
	});
	const root = () => tree.root;
	const island = title => root().findAll(node => node.type === "Island" && node.props.title === title)[0];
	const field = name => root().findAll(node => node.type === "Field" && node.props.label === name)[0];
	const buttons = () => root().findAll(node => node.type === "Button" || node.type === "ButtonLink");
	const view = {
		root,
		// Text runs are joined with spaces, so punctuation after a name is pulled back.
		said: () => text(root()).replace(/ ([,.?])/g, "$1"),
		island,
		meta: () => island("Settings").props.meta,
		/** What the page says about the last action, in the Settings column. */
		notes: () => island("Settings").findAll(node => node.type === "Note" && node.props.live !== undefined),
		usage: () => island("Where it is used"),
		field,
		error: name => field(name)?.props.error,
		value: name => field(name).findByType("TextInput").props.value,
		type: (name, value) =>
			act(async () => field(name).findByType("TextInput").props.onChange({ target: { value } })),
		buttons,
		button: words => buttons().find(node => label(node) === words),
		press: words => act(async () => view.button(words).props.onClick()),
		primaries: () => buttons().filter(node => node.props.variant === "primary").length,
		preview: () => root().findByType("CollectorPreview").props,
		/** The question observers would answer, as the collector view is given it. */
		observed: () => {
			const { form, focusQuestionId } = view.preview();
			return form.questions.find(question => question.id === focusQuestionId);
		},
		deleteDialog: () => root().findAll(node => node.type === "Dialog" && node.props.trigger)[0],
		openDelete: () => act(async () => view.deleteDialog().props.onOpenChange(true)),
		/** Follows a link away from the page, which the guard holds while there are unsaved edits. */
		ask: to => act(async () => globalThis.__askToLeave(to)),
		leaving: () => root().findAll(node => node.type === "Dialog" && !node.props.trigger && node.props.open)[0],
		keepEditing: () => act(async () => view.leaving().props.onOpenChange(false)),
		dialogSaid: () => text(view.deleteDialog()).replace(/ ([,.?])/g, "$1"),
		radios: () => root().findByType("RadioRows"),
		choose: value => act(async () => view.radios().props.onValueChange(value)),
		answer: result => act(async () => run.calls.at(-1).resolve(result)),
		reject: error => act(async () => run.calls.at(-1).reject(error)),
		kinds: () => run.calls.map(call => call.kind),
		close: () => act(async () => tree.unmount())
	};
	return view;
}

/* ── Read-only ────────────────────────────────────────────────────────────── */

const LINES = {
	universal: "Universal variables are the same for every organization and cannot be changed here.",
	organization: "Only organization owners and admins can change Organization variables.",
	viewer: "Only project managers can change this variable."
};

test("read-only pages show facts and one line saying who can change it, with no control that cannot act", async () => {
	const library = libraryOf([entryOf(AGE1, false), entryOf(WEATHER, false), entryOf(SHADE, false)]);
	const cases = [
		[AGE1, "universal", "project", "Used in 1 saved form in this project."],
		[WEATHER, "organization", "project", "Used in 1 saved form in this project."],
		// A viewer counts only the forms they can open.
		[SHADE, "viewer", "open", "Used in 1 form you can open in this project."]
	];
	for (const [item, line, reach, count] of cases) {
		const view = await render(
			editProps({ detail: detailOf(item), library, canEdit: false, reach, usage: usageOf({ forms: [FORM] }) })
		);
		for (const [key, words] of Object.entries(LINES))
			assert.equal(view.said().includes(words), key === line, `${item.code}: ${words}`);
		assert.deepEqual(
			view
				.buttons()
				.map(label)
				.filter(words => /\b(save|discard|delete|reload)\b/i.test(words)),
			[],
			`${item.code} offers nothing it cannot do`
		);
		assert.equal(view.root().findAllByType("TextInput").length, 0, "facts, not inputs");
		assert.equal(view.deleteDialog(), undefined);
		assert.equal(view.meta(), `Revision ${item.revision}`);
		assert.ok(text(view.usage()).includes(count));
		assert.equal(view.observed().label, item.settings.label, "observers see the saved wording");
		assert.ok(
			run.dirty.every(dirty => dirty === false),
			"nothing to guard"
		);
		await view.close();
	}
});

/* ── Editing ──────────────────────────────────────────────────────────────── */

test("an edit shows Save, Discard and the edit note, guards leaving, and changes what observers see at once", async () => {
	const view = await render(editProps());
	assert.equal(view.meta(), "Revision 3");
	assert.equal(view.button("Save"), undefined, "Save is hidden, not disabled, until something changes");
	assert.equal(view.button("Discard"), undefined);
	assert.ok(view.deleteDialog(), "a clean variable offers Delete");
	assert.equal(view.said().includes(EDIT_NOTE), false);
	assert.equal(view.observed().label, "Shade over the child");
	// Automatic answers come from the signed-in person and the time the page was read, never made-up values.
	assert.equal(view.preview().captureInstant, NOW);
	assert.deepEqual(view.preview().observer, { userId: uuid(900), code: "MR" });

	await view.type("Question Text", "Shade over the target child");
	assert.equal(view.meta(), "Unsaved changes");
	assert.equal(view.button("Save").props.variant, "primary");
	assert.equal(view.button("Discard").props.variant, "outline");
	assert.equal(view.primaries(), 1, "one primary action on the page");
	assert.ok(view.said().includes(EDIT_NOTE));
	assert.equal(run.dirty.at(-1), true, "the leave guard is armed");
	assert.equal(view.deleteDialog(), undefined, "Delete waits until the edits are saved or discarded");
	assert.equal(view.observed().label, "Shade over the target child");

	await view.press("Discard");
	assert.equal(view.value("Question Text"), "Shade over the child");
	assert.equal(view.button("Save"), undefined);
	assert.equal(run.dirty.at(-1), false);
	assert.equal(view.observed().label, "Shade over the child");
	assert.equal(run.calls.length, 0, "nothing was sent");
	await view.close();
});

test("Save sends the loaded revision once with only what the library stores, and the answer becomes the page", async () => {
	const view = await render(editProps());
	await view.type("Question Text", "Shade over the target child");
	await view.press("Save");
	assert.deepEqual(view.kinds(), ["replace"]);
	const { input } = run.calls[0];
	assert.deepEqual(input.scope, PROJECT_SCOPE);
	assert.equal(input.variable, SHADE.id);
	assert.equal(input.etag, etag(SHADE.id, 3), "exactly the ETag of the copy on screen");
	assert.deepEqual(Object.keys(input.body).sort(), ["group", "section", "settings"]);
	assert.deepEqual([input.body.group, input.body.section], ["Site specifics", "Setting"]);
	assert.equal(input.body.settings.label, "Shade over the target child");
	assert.equal(input.body.settings.exportColumn, "Shade_Child");
	assert.equal(input.body.settings.source, SHADE.settings.source, "where it came from is kept");
	for (const key of ["id", "code", "act", "librarySource"])
		assert.equal(key in input.body.settings, false, `${key} stays in the form`);

	await view.answer({ status: "done", detail: detailOf(relabel(SHADE, "Shade over the target child"), 4) });
	assert.equal(view.meta(), "Revision 4");
	assert.equal(view.button("Save"), undefined);
	assert.deepEqual(
		run.toasts.map(toast => [toast.title, toast.description]),
		[["Shade1 is saved", "Forms that already use this variable keep their copy."]]
	);

	// The next change names the revision the answer carried.
	await view.type("Question Text", "Shade again");
	await view.press("Save");
	assert.equal(run.calls.at(-1).input.etag, etag(SHADE.id, 4));
	await view.close();
});

test("a problem found before sending is said on its field and announced, focus goes to it, and nothing is sent", async () => {
	const view = await render(editProps());
	await view.type("Question Text", "");
	assert.equal(view.error("Question Text"), "Enter the question as observers read it.");
	await view.press("Save");
	assert.equal(run.calls.length, 0);
	assert.deepEqual(view.notes().map(text), ["Enter the question as observers read it."]);
	// Focus goes to the part the announced problem is about, not to whichever field is marked first.
	assert.deepEqual(run.focused, ['[data-problem="label"] :is(input:not([type="hidden"]), select, textarea, button)']);
	await view.type("Question Text", "Shade");
	assert.deepEqual(view.notes(), [], "the announcement goes once the problem is fixed");
	await view.close();
});

test("a stale save keeps the edits, says so in the library's words, and offers Reload instead of a second save", async () => {
	const view = await render(editProps());
	await view.type("Question Text", "Mine");
	await view.press("Save");
	await view.answer(failure({ httpStatus: 412, code: "revision_conflict", message: STALE }));
	assert.ok(view.said().includes(STALE));
	assert.equal(view.value("Question Text"), "Mine", "nothing is merged or lost");
	assert.equal(view.button("Save"), undefined, "no save that is known to fail");
	assert.ok(view.button("Reload"));
	assert.deepEqual(run.focused, ["a[href], button"], "focus moves from the Save that went to Reload");
	assert.equal(view.deleteDialog(), undefined);
	const DELETE_LATER = "Save or discard your changes to delete this variable.";
	assert.equal(view.said().includes(DELETE_LATER), false, "neither would bring Delete back; only Reload does");

	// Reload with edits on screen asks first.
	await view.press("Reload");
	const confirm = () =>
		view.root().findAll(node => node.type === "Dialog" && node.props.title === "Reload without your edits?")[0];
	assert.equal(confirm().props.open, true);
	assert.deepEqual(view.kinds(), ["replace"], "nothing read before the person agrees");
	await act(async () => confirm().props.onOpenChange(false));

	await view.press("Discard");
	assert.ok(view.said().includes(STALE), "still stale without the edits");
	assert.equal(view.deleteDialog(), undefined, "a stale revision is not deleted either");
	await view.press("Reload");
	assert.deepEqual(view.kinds(), ["replace", "read"]);
	await view.answer(read(detailOf(relabel(SHADE, "Theirs"), 4)));
	assert.equal(view.meta(), "Revision 4");
	assert.equal(view.value("Question Text"), "Theirs");
	assert.equal(view.said().includes(STALE), false);
	assert.deepEqual(view.kinds(), ["replace", "read"], "never sent again");
	assert.equal(run.focused.at(-1), FIRST_FIELD, "Reload is gone, so focus goes to the settings it brought");
	await view.type("Question Text", "Mine again");
	assert.ok(view.said().includes(DELETE_LATER), "an edit to the latest revision can be saved or discarded");
	await view.close();
});

test("Reload that finds the variable gone says so and moves focus to the way back", async () => {
	const view = await render(editProps());
	await view.type("Question Text", "Mine");
	await view.press("Save");
	await view.answer(failure({ httpStatus: 412, code: "revision_conflict", message: STALE }));
	await view.press("Discard");
	run.focused.length = 0;
	await view.press("Reload");
	await view.answer({ status: "gone" });
	assert.deepEqual(run.focused, ["a[href], button"]);
	await view.close();
});

test("a save whose reply is lost is read back once and adopted when it landed; it is never sent again", async () => {
	const view = await render(editProps());
	await view.type("Question Text", "Mine");
	await view.press("Save");
	const sent = run.calls[0].input.body;
	await view.reject(new TypeError("Failed to fetch"));
	assert.deepEqual(view.kinds(), ["replace", "read"]);
	assert.deepEqual(run.calls[1].input, { scope: PROJECT_SCOPE, variable: SHADE.id });

	await view.answer(
		read(detailOf({ ...SHADE, group: sent.group, section: sent.section, settings: sent.settings }, 4))
	);
	assert.ok(view.said().includes("Saved. Activity Maps confirmed it after the connection dropped."));
	assert.equal(view.meta(), "Revision 4");
	assert.equal(view.button("Save"), undefined);
	assert.deepEqual(view.kinds(), ["replace", "read"]);
	await view.close();
});

test("a lost save that did not land, could not be read back, or met another change says which, and only reads", async () => {
	// No answer from the API; the read-back finds the revision the page loaded.
	let view = await render(editProps());
	await view.type("Question Text", "Mine");
	await view.press("Save");
	await view.answer(failure({ outcome: "unconfirmed", httpStatus: 503, code: "unavailable", message: "x" }));
	assert.deepEqual(view.kinds(), ["replace", "read"]);
	await view.answer(read(detailOf(SHADE)));
	assert.ok(
		view
			.said()
			.includes(
				"Activity Maps could not confirm the save. This variable is unchanged in the library. Your edits are still here. Save again when you are connected."
			)
	);
	assert.equal(view.value("Question Text"), "Mine");
	assert.ok(view.button("Save"), "saving again is the person's choice");
	await view.close();

	// The read-back fails too: nothing is claimed, and Check again reads again.
	view = await render(editProps());
	await view.type("Question Text", "Mine");
	await view.press("Save");
	await view.reject(new TypeError("Failed to fetch"));
	await view.reject(new TypeError("Failed to fetch"));
	assert.ok(view.said().includes(UNCONFIRMED_CHANGE_COPY));
	assert.equal(view.said().includes("Nothing was saved"), false);
	await view.press("Check again");
	assert.deepEqual(view.kinds(), ["replace", "read", "read"]);
	await view.answer(read(detailOf(relabel(SHADE, "Theirs"), 4)));
	assert.ok(view.said().includes(STALE), "someone else's revision is not adopted as this save");
	assert.equal(view.value("Question Text"), "Mine");
	await view.close();

	// The variable is gone.
	view = await render(editProps());
	await view.type("Question Text", "Mine");
	await view.press("Save");
	await view.reject(new TypeError("Failed to fetch"));
	await view.answer({ status: "gone" });
	assert.ok(view.said().includes(GONE));
	assert.equal(view.button("Back to Library").props.href, LIBRARY_HREF);
	assert.equal(view.button("Save"), undefined);
	assert.deepEqual(view.kinds(), ["replace", "read"]);
	await view.close();
});

test("a page older than the server or a signed-out browser keeps the edits and says nothing was saved", async () => {
	const { UnrecognizedActionError } = await import(unrecognized);
	const view = await render(editProps());
	await view.type("Question Text", "Mine");
	await view.press("Save");
	await view.reject(new UnrecognizedActionError('Server Action "40ab" was not found'));
	assert.deepEqual(view.kinds(), ["replace"], "a call that never ran is not read back");
	assert.match(view.notes().map(text).join(" "), /was updated while this page was open\. Nothing was saved\./);
	assert.equal(view.value("Question Text"), "Mine");
	await view.close();
});

test("a refused change names each variable it would break, a shared data column included, and keeps every edit", async () => {
	const library = libraryOf([entryOf(SHADE, true), entryOf(CLIMB, false), entryOf(REST, false)]);
	const view = await render(editProps({ library }));
	await view.type("Question Text", "Mine");
	await view.press("Save");
	await view.answer(
		failure({
			code: "library_dependency_conflict",
			message: "This change would break another variable. Nothing was saved.",
			issues: [
				{ kind: "option_missing", path: ["settings", "options"], variable_ids: [CLIMB.id] },
				{
					kind: "duplicate_column",
					path: ["settings", "exportColumn"],
					variable_ids: [REST.id],
					data_column: "Shade_Child"
				}
			],
			blockers: { variables: [linkOf(CLIMB), linkOf(REST)], templates: [] }
		})
	);
	const [note] = view.notes();
	assert.equal(note.props.title, "This change would break another variable. Nothing was saved.");
	assert.deepEqual(note.findAllByType("li").map(text), [
		"Climb2 needs an answer this change removes.",
		"Rest1 and the variables its display rule or answers need would share the data column Shade_Child."
	]);
	assert.deepEqual(
		note.findAllByType("TextLink").map(link => link.props.href),
		[`${VARIABLES_HREF}/${CLIMB.id}`, `${VARIABLES_HREF}/${REST.id}`]
	);
	assert.equal(view.said().includes(CLIMB.id), false, "a variable is named, never shown by its identity");
	assert.equal(view.value("Question Text"), "Mine");
	assert.ok(view.button("Save"));
	assert.deepEqual(view.kinds(), ["replace"]);
	await view.close();
});

test("a refused change names a variable in another project by the code the API sent, not as another variable", async () => {
	// The page's read lists neither: both are in projects this page is not about.
	const view = await render(editProps({ library: libraryOf([entryOf(SHADE, true)]) }));
	await view.type("Question Text", "Mine");
	await view.press("Save");
	const away = { project_id: uuid(990) };
	await view.answer(
		failure({
			code: "library_dependency_conflict",
			message: "This change would break another variable. Nothing was saved.",
			issues: [CLIMB, REST].map(({ id }) => ({
				kind: "option_missing",
				path: ["settings", "options"],
				variable_ids: [id]
			})),
			blockers: { variables: [CLIMB, REST].map(item => ({ ...linkOf(item), ...away })), templates: [] }
		})
	);
	const [note] = view.notes();
	assert.deepEqual(note.findAllByType("li").map(text), [
		"Climb2 needs an answer this change removes. It is in another project.",
		"Rest1 needs an answer this change removes. It is in another project."
	]);
	assert.equal(note.findAllByType("TextLink").length, 0, "neither has a page here to link to");
	await view.close();
});

/* ── Usage ────────────────────────────────────────────────────────────────── */

test("the usage column lists each form once with its versions linked, then the variables that use it", async () => {
	const library = libraryOf([entryOf(SHADE, true), entryOf(CLIMB, false)]);
	const elsewhere = { ...linkOf(REST), id: uuid(599), code: "Far1", label: "Far away" };
	const view = await render(
		editProps({ library, usage: usageOf({ forms: [FORM], dependents: [CLIMB, elsewhere] }) })
	);
	const panel = view.usage();
	assert.ok(text(panel).includes("Used in 1 saved form in this project."));
	assert.equal(text(panel).split("Play survey").length - 1, 1, "each form once");
	const links = panel.findAllByType("TextLink").map(link => [text(link), link.props.href]);
	assert.deepEqual(links, [
		["play-survey-v2", "/o/web-acceptance/p/play-study/forms/versions/play-survey-v2"],
		["play-survey-v1", "/o/web-acceptance/p/play-study/forms/versions/play-survey-v1"],
		["Climb2 · Climbing height · Project", `${VARIABLES_HREF}/${CLIMB.id}`]
	]);
	assert.deepEqual(
		panel.findAllByType("StateBadge").map(badge => badge.props.state),
		["draft", "published"]
	);
	assert.ok(
		text(panel).includes("Far1 · Far away · Project"),
		"a variable this page cannot open is named, not linked"
	);
	assert.doesNotMatch(view.said(), /template/i, "no template line until templates exist");
	await view.close();
});

test("the organization's page counts the organization's forms and says project variables are not listed", async () => {
	const library = {
		context: { organization_id: ORG, project_id: null },
		sites: [],
		variables: [entryOf(WEATHER, true)]
	};
	const view = await render(
		editProps({
			scope: { kind: "organization", org: ORG_SLUG },
			projectId: null,
			libraryHref: `/o/${ORG_SLUG}/library`,
			variablesHref: `/o/${ORG_SLUG}/library/variables`,
			detail: detailOf(WEATHER),
			library
		})
	);
	const said = text(view.usage()).replace(/ ([,.?])/g, "$1");
	assert.ok(said.includes("No saved form in this organization uses it yet."));
	assert.ok(said.includes("No variable in this organization uses it. Variables in projects are not listed here."));
	await view.close();
});

test("a usage read that failed says so and reads again; Delete then has no delete button until it is known", async () => {
	const view = await render(editProps({ usage: USAGE_FAILED }));
	const note = view.usage().findByType("Note");
	assert.equal(note.props.title, "Couldn't check where this variable is used.");
	assert.ok(view.deleteDialog(), "still editable: the list said so");

	await view.openDelete();
	assert.ok(view.dialogSaid().includes("Couldn't check which variables use it."));
	assert.equal(view.button("Delete Shade1"), undefined);

	// The dialog's Try again reads the variable and its usage again; a read that fails says why.
	const tryAgain = view.deleteDialog().findAll(node => node.type === "Button" && label(node) === "Try again")[0];
	await act(async () => tryAgain.props.onClick());
	assert.deepEqual(view.kinds(), ["read"]);
	await view.answer({
		status: "failed",
		failure: failure({ outcome: "unconfirmed", httpStatus: null, code: "unknown", message: "No answer." })
	});
	assert.ok(text(view.usage()).includes("No answer."));
	assert.equal(view.button("Delete Shade1"), undefined);

	await view.press("Try again");
	assert.deepEqual(view.kinds(), ["read", "read"]);
	await view.answer(read(detailOf(SHADE), usageOf({ forms: [FORM] })));
	assert.ok(text(view.usage()).includes("Used in 1 saved form in this project."));
	assert.equal(view.deleteDialog().props.title, "Delete Shade1?");
	assert.ok(view.button("Delete Shade1"));
	await view.close();
});

/* ── Delete ───────────────────────────────────────────────────────────────── */

test("Delete: a variable that others still need has no delete button, only what to change first", async () => {
	const library = libraryOf([entryOf(SHADE, true), entryOf(CLIMB, false)]);
	const view = await render(editProps({ library, usage: usageOf({ dependents: [CLIMB] }) }));
	await view.openDelete();
	const dialog = view.deleteDialog();
	assert.equal(dialog.props.title, "Shade1 is still in use");
	assert.ok(view.dialogSaid().includes("Climb2's display rule needs this variable. Change that rule first."));
	assert.equal(view.button("Delete Shade1"), undefined);
	assert.deepEqual(
		dialog.findAllByType("DialogClose").map(close => label(close.findByType("Button"))),
		["Close"]
	);
	assert.equal(run.calls.length, 0);
	await view.close();
});

test("Delete: a refusal after a clear check shows the variables it names, and never offers the delete again", async () => {
	const library = libraryOf([entryOf(SHADE, true), entryOf(CLIMB, false)]);
	const view = await render(editProps({ library }));
	await view.openDelete();
	assert.equal(view.deleteDialog().props.title, "Delete Shade1?");
	assert.equal(
		view.deleteDialog().props.description,
		"Forms that already use this variable keep their copy. It cannot be brought back."
	);
	assert.ok(view.button("Keep the variable"));
	assert.equal(view.button("Delete Shade1").props.variant, "danger-solid");

	await view.press("Delete Shade1");
	assert.deepEqual(run.calls[0].input, { scope: PROJECT_SCOPE, variable: SHADE.id, etag: etag(SHADE.id, 3) });
	await view.answer(
		failure({
			message: "Other variables still use this variable. Nothing was deleted.",
			blockers: { variables: [linkOf(CLIMB)], templates: [] }
		})
	);
	assert.equal(view.deleteDialog().props.title, "Shade1 is still in use");
	assert.ok(view.dialogSaid().includes("Other variables still use this variable. Nothing was deleted."));
	assert.ok(view.dialogSaid().includes("Climb2's display rule needs this variable. Change that rule first."));
	assert.equal(view.button("Delete Shade1"), undefined);
	assert.deepEqual(view.kinds(), ["delete"]);
	await view.close();
});

test("Delete: a refusal that names no variable says so safely; Reload reads which before anything else", async () => {
	const library = libraryOf([entryOf(SHADE, true), entryOf(CLIMB, false)]);
	const view = await render(editProps({ library }));
	await view.openDelete();
	await view.press("Delete Shade1");
	const safe = "Other variables still use this variable, so it was not deleted. Reload to see which.";
	await view.answer(failure({ message: safe, blockers: null }));
	assert.ok(view.dialogSaid().includes(safe));
	assert.equal(view.button("Delete Shade1"), undefined, "never claims it is deletable");
	await view.press("Reload");
	assert.deepEqual(view.kinds(), ["delete", "read"]);
	await view.answer(read(detailOf(SHADE), usageOf({ dependents: [CLIMB] })));
	assert.equal(view.deleteDialog().props.open, true);
	assert.equal(view.deleteDialog().props.title, "Shade1 is still in use");
	assert.equal(view.button("Delete Shade1"), undefined);
	await view.close();
});

test("Delete: a lost reply is read back; gone says so without claiming this request deleted it", async () => {
	const view = await render(editProps());
	await view.openDelete();
	await view.press("Delete Shade1");
	await view.reject(new TypeError("Failed to fetch"));
	assert.deepEqual(view.kinds(), ["delete", "read"]);
	await view.answer({ status: "gone" });
	assert.ok(view.dialogSaid().includes(GONE));
	assert.equal(view.dialogSaid().includes("is deleted"), false);
	assert.equal(view.button("Back to Library").props.href, LIBRARY_HREF);
	assert.equal(view.button("Delete Shade1"), undefined);
	assert.deepEqual(run.toasts, []);
	assert.deepEqual(run.went, [], "nothing leaves the page by itself");

	// Closed, the page says it in the dialog's place, and focus goes to the way back.
	await act(async () => view.deleteDialog().props.onOpenChange(false));
	assert.equal(Boolean(view.deleteDialog()), false, "no Delete for a variable that is gone");
	assert.deepEqual(view.notes().map(text), [GONE]);
	assert.equal(view.button("Back to Library").props.href, LIBRARY_HREF);
	assert.deepEqual(run.focused, ["a[href], button"]);
	assert.deepEqual(view.kinds(), ["delete", "read"]);
	await view.close();
});

test("Delete: a lost reply that left the variable says so, and deleting again is a deliberate choice", async () => {
	const view = await render(editProps());
	await view.openDelete();
	await view.press("Delete Shade1");
	await view.answer(failure({ outcome: "unconfirmed", httpStatus: 502, code: "unavailable", message: "x" }));
	assert.deepEqual(view.kinds(), ["delete", "read"]);
	await view.answer(read(detailOf(SHADE)));
	assert.ok(
		view.dialogSaid().includes("Activity Maps could not confirm the delete. The variable is still in the library.")
	);
	assert.ok(view.button("Delete Shade1"), "offered again, not sent again");
	assert.deepEqual(view.kinds(), ["delete", "read"]);
	await view.close();
});

test("Delete: success leaves for the Library page; a stale delete reloads and shows the latest before offering it", async () => {
	let view = await render(editProps());
	await view.openDelete();
	await view.press("Delete Shade1");
	await view.answer({ status: "done" });
	assert.deepEqual(
		run.toasts.map(toast => [toast.title, toast.description]),
		[["Shade1 is deleted", "Forms that used it keep their copy."]]
	);
	assert.deepEqual(run.went, [LIBRARY_HREF]);
	assert.equal(view.deleteDialog().props.open, false);
	await view.close();

	view = await render(editProps());
	await view.openDelete();
	await view.press("Delete Shade1");
	const stale = "This variable changed since you opened it. Nothing was deleted. Reload to see the latest.";
	await view.answer(failure({ httpStatus: 412, code: "revision_conflict", message: stale }));
	assert.ok(view.dialogSaid().includes(stale));
	assert.equal(view.button("Delete Shade1"), undefined);
	await view.press("Reload");
	await view.answer(read(detailOf(relabel(SHADE, "Theirs"), 4)));
	assert.equal(view.deleteDialog().props.open, false, "the page shows what changed first");
	assert.equal(view.meta(), "Revision 4");
	await view.openDelete();
	await view.press("Delete Shade1");
	assert.equal(run.calls.at(-1).input.etag, etag(SHADE.id, 4), "a new delete names the revision now on screen");
	await view.close();
});

test("Delete: the dialog waits for a delete on its way; an answer after the person left takes them nowhere", async () => {
	let view = await render(editProps());
	await view.openDelete();
	await view.press("Delete Shade1");
	await act(async () => view.deleteDialog().props.onOpenChange(false));
	assert.equal(view.deleteDialog().props.open, true, "nothing can be typed on a page the delete is about to leave");
	await view.answer(failure({ httpStatus: 409, code: "library_dependency_conflict", message: "Refused." }));
	await act(async () => view.deleteDialog().props.onOpenChange(false));
	assert.equal(view.deleteDialog().props.open, false, "answered, it closes again");

	// Even while another action on the page is still to be answered.
	let answerOther;
	await act(async () => React.startTransition(() => new Promise(resolve => (answerOther = resolve))));
	await view.openDelete();
	await view.press("Delete Shade1");
	await view.answer(failure({ httpStatus: 409, code: "library_dependency_conflict", message: "Refused." }));
	await act(async () => view.deleteDialog().props.onOpenChange(false));
	assert.equal(view.deleteDialog().props.open, false);
	await act(async () => answerOther());
	await view.close();

	// The browser's Back button needs no dialog closed first.
	view = await render(editProps());
	await view.openDelete();
	await view.press("Delete Shade1");
	await view.close();
	await act(async () => run.calls.at(-1).resolve({ status: "done" }));
	assert.equal(run.toasts.at(-1).title, "Shade1 is deleted");
	assert.deepEqual(run.went, []);
});

/* ── Save and leave ───────────────────────────────────────────────────────── */

const ELSEWHERE = `/o/${ORG_SLUG}/p/play-study/forms`;

/** An edit, a link followed, and "Save and leave" pressed: the save is on its way. */
async function saveAndLeave() {
	const view = await render(editProps());
	await view.type("Question Text", "Shade over the target child");
	await view.ask(LIBRARY_HREF);
	await view.press("Save and leave");
	assert.deepEqual(view.kinds(), ["replace"]);
	return view;
}
const savedAnswer = () => ({ status: "done", detail: detailOf(relabel(SHADE, "Shade over the target child"), 4) });
const lastToast = () => [run.toasts.at(-1).title, run.toasts.at(-1).description, run.toasts.at(-1).tone];
const KEPT_COPY = ["Shade1 is saved", "Forms that already use this variable keep their copy.", "saved"];
const NEWER = ["Shade1 is saved", "Your newer edits are not saved yet.", "waiting"];

test("Save and leave goes where the person asked, once the save has landed", async () => {
	const view = await saveAndLeave();
	assert.deepEqual(run.left, [], "not before the answer");
	await view.answer(savedAnswer());
	assert.deepEqual(run.left, [LIBRARY_HREF]);
	assert.deepEqual(lastToast(), KEPT_COPY);
	await view.close();
});

test("Keep editing while Save and leave is on its way cancels the leave, and what is typed next stays unsaved", async () => {
	let view = await saveAndLeave();
	await view.keepEditing();
	await view.type("Question Text", "Shade, and more");
	await view.answer(savedAnswer());
	assert.deepEqual(run.left, [], "the cancelled leave is honoured");
	assert.equal(view.value("Question Text"), "Shade, and more");
	assert.equal(view.meta(), "Unsaved changes");
	assert.deepEqual(lastToast(), NEWER);
	// The newer edit saves on top of the revision that landed.
	await view.press("Save");
	assert.equal(run.calls.at(-1).input.etag, etag(SHADE.id, 4));
	assert.equal(run.calls.at(-1).input.body.settings.label, "Shade, and more");
	await view.close();

	// Nothing more typed: still cancelled.
	view = await saveAndLeave();
	await view.keepEditing();
	await view.answer(savedAnswer());
	assert.deepEqual(run.left, []);
	assert.equal(view.meta(), "Revision 4");
	assert.deepEqual(lastToast(), KEPT_COPY);
	await view.close();
});

test("asking to leave again before the save lands: newer edits are asked about, and none means going there", async () => {
	let view = await saveAndLeave();
	await view.keepEditing();
	await view.type("Question Text", "Shade, and more");
	await view.ask(ELSEWHERE);
	await view.answer(savedAnswer());
	assert.deepEqual(run.left, [], "the newer edits are not saved, so the question stands");
	assert.ok(view.leaving());
	assert.equal(view.value("Question Text"), "Shade, and more");
	await view.close();

	view = await saveAndLeave();
	await view.keepEditing();
	await view.ask(ELSEWHERE);
	await view.answer(savedAnswer());
	assert.deepEqual(run.left, [ELSEWHERE], "where the person is asking to go now, not where they first asked");
	await view.close();
});

test("Leave without saving while the save is on its way: it says what was saved, and names no newer edits", async () => {
	const view = await saveAndLeave();
	await view.press("Leave without saving");
	assert.deepEqual(run.left, [LIBRARY_HREF]);
	await view.answer(savedAnswer());
	assert.deepEqual(lastToast(), KEPT_COPY);
	assert.deepEqual(run.left, [LIBRARY_HREF], "left once");
	await view.close();
});

test("Save and leave whose reply is lost, or that is refused, stays and says so on the page", async () => {
	let view = await saveAndLeave();
	await view.reject(new TypeError("Failed to fetch"));
	assert.equal(Boolean(view.leaving()), false, "the question makes way for what happened");
	assert.deepEqual(view.kinds(), ["replace", "read"]);
	await view.answer(read(detailOf(relabel(SHADE, "Shade over the target child"), 4)));
	assert.match(view.said(), /Saved\. Activity Maps confirmed it after the connection dropped\./);
	assert.deepEqual(run.left, []);
	await view.close();

	view = await saveAndLeave();
	await view.answer(failure({ httpStatus: 412, code: "revision_conflict", message: STALE }));
	assert.equal(Boolean(view.leaving()), false);
	assert.ok(view.said().includes(STALE));
	assert.deepEqual(run.left, []);
	await view.close();
});

/* ── A new variable ───────────────────────────────────────────────────────── */

test("a new variable asks for its level first, preselected from the Library page's filter", async () => {
	const view = await render(createProps());
	assert.deepEqual(
		view.radios().props.options.map(option => [option.value, option.label, option.description]),
		[
			["project", "Project", "Only this project's forms can use it."],
			[`site-${SITE.id}`, "Site · Fall Creek", "Only this site's forms can use it."]
		],
		"Organization is offered only to owners and admins"
	);
	assert.equal(view.radios().props.value, "");
	assert.equal(view.field("Code"), undefined, "the rest waits for the level");
	assert.equal(view.button("Save variable"), undefined);
	assert.ok(view.said().includes("Choose a level to see the rest of the settings."));

	await view.choose(`site-${SITE.id}`);
	assert.equal(view.field("Code").props.hint, "Not editable after first save.");
	assert.equal(view.field("Data column").props.hint, "In a form this becomes the question's ID.");
	assert.equal(view.button("Save variable").props.variant, "primary");
	assert.equal(view.primaries(), 1);
	assert.equal(view.button("Cancel").props.href, LIBRARY_HREF);
	assert.equal(view.preview().siteName, "Fall Creek", "observers are at the variable's site");
	await view.close();

	const owner = await render(
		createProps({
			destinations: destinationsFor({ scope: "project", sites: [SITE], canManageOrganization: true }),
			initialDestination: { level: "project" }
		})
	);
	assert.equal(owner.radios().props.value, "project");
	assert.equal(owner.radios().props.options.at(-1).value, "organization");
	assert.ok(owner.field("Code"));
	await owner.close();
});

test("a new variable says what is missing before sending, including a code its library already has", async () => {
	const view = await render(createProps({ initialDestination: { level: "project" } }));
	await view.press("Save variable");
	assert.equal(run.calls.length, 0);
	assert.equal(view.error("Code"), "Start with a letter, then use letters, digits, - or _ (up to 100).");
	assert.equal(view.field("Code").props.hint, undefined, "the error replaces the hint");
	assert.equal(view.error("Question Text"), "Enter the question as observers read it.");
	assert.equal(view.error("Group"), "Use 1 to 100 characters.");
	assert.deepEqual(run.focused, ['[data-problem="code"] :is(input:not([type="hidden"]), select, textarea, button)']);

	await view.type("Code", "Shade1");
	assert.equal(view.error("Code"), "Shade1 is already a code in the Project library. Choose another code.");
	await view.choose(`site-${SITE.id}`);
	assert.equal(view.error("Code"), undefined, "the site's library is another library");
	await view.close();
});

test("saving a new variable sends one item to its level; a taken code is said on Code; the answer opens its page", async () => {
	const view = await render(createProps({ initialDestination: { level: "site", siteId: SITE.id } }));
	await view.type("Code", "Shade9");
	await view.type("Question Text", "Shade at the site");
	await view.type("Data column", "Shade_Site");
	await view.type("Group", "Site specifics");
	await view.press("Save variable");
	assert.deepEqual(view.kinds(), ["create"]);
	const { input } = run.calls[0];
	assert.deepEqual(input.scope, PROJECT_SCOPE);
	assert.equal(input.items.length, 1);
	const [item] = input.items;
	assert.deepEqual(
		{ ...item, settings: undefined },
		{
			client_key: "variable",
			level: "site",
			site_id: SITE.id,
			code: "Shade9",
			group: "Site specifics",
			section: "Record",
			settings: undefined
		}
	);
	assert.equal(item.settings.label, "Shade at the site");
	assert.equal(item.settings.exportColumn, "Shade_Site");
	assert.equal(item.settings.source, ADDED_SOURCE);
	for (const key of ["id", "code", "act", "librarySource"]) assert.equal(key in item.settings, false, key);

	const taken = "Shade9 is already a code in the Site library. Choose another code.";
	await view.answer(
		failure({
			code: "library_code_conflict",
			message: taken,
			codeConflict: { code: "Shade9", level: "site", site_id: SITE.id, existing_variable_id: uuid(598) }
		})
	);
	assert.equal(view.error("Code"), taken);
	assert.deepEqual(view.notes(), [], "said beside the code only");
	assert.equal(view.value("Question Text"), "Shade at the site", "every input is kept");
	await view.type("Code", "Shade10");
	assert.equal(view.error("Code"), undefined, "the refusal spoke of the old code");

	await view.press("Save variable");
	const made = {
		...detailOf(
			variable(
				uuid(597),
				"Shade10",
				{ label: "Shade at the site", exportColumn: "Shade_Site", kind: "one" },
				{ level: "site" }
			)
		)
	};
	await view.answer({ status: "done", created: [{ client_key: "variable", variable: made }] });
	assert.deepEqual(
		run.toasts.map(toast => toast.title),
		["Shade10 is in the Site library"]
	);
	assert.deepEqual(run.went, [`${VARIABLES_HREF}/${made.id}`]);
	assert.deepEqual(view.kinds(), ["create", "create"]);
	await view.close();
});

test("a new variable whose reply is lost is looked for, shown to check, and opened only when the person asks", async () => {
	const fill = async view => {
		await view.type("Code", "Shade9");
		await view.type("Question Text", "Shade at the site");
		await view.type("Data column", "Shade_Site");
		await view.type("Group", "Site specifics");
		await view.press("Save variable");
	};
	let view = await render(createProps({ initialDestination: { level: "project" } }));
	await fill(view);
	await view.reject(new TypeError("Failed to fetch"));
	assert.deepEqual(view.kinds(), ["create", "library"]);
	assert.deepEqual(run.calls[1].input, { scope: PROJECT_SCOPE });
	const found = variable(
		uuid(596),
		"Shade9",
		{ label: "Shade at the site", exportColumn: "Shade_Site", kind: "one" },
		{ level: "project", revision: 1 }
	);
	await view.answer({ status: "done", library: libraryOf([entryOf(SHADE, true), entryOf(found, true)]) });
	assert.ok(
		view
			.said()
			.includes("A variable with this code is in the library. Check it is the one you saved before you use it.")
	);
	const facts = view
		.island("Settings")
		.findAll(node => node.type === "FactsList")
		.at(-1).props.items;
	assert.deepEqual(
		facts.map(fact => [fact.label, fact.value]),
		[
			["Code", "Shade9"],
			["Question Text", "Shade at the site"],
			["Data column", "Shade_Site"],
			["Level", "Project"],
			["Revision", "1"]
		]
	);
	assert.deepEqual(run.went, [], "never adopted without the person's click");
	await view.press("Open Shade9");
	assert.deepEqual(run.went, [`${VARIABLES_HREF}/${found.id}`]);
	assert.deepEqual(view.kinds(), ["create", "library"], "the create is never sent again");
	await view.close();

	// Nothing with that code yet: the page does not say nothing was saved, and checks again on request.
	view = await render(createProps({ initialDestination: { level: "project" } }));
	await fill(view);
	await view.answer(failure({ outcome: "unconfirmed", httpStatus: 504, code: "unavailable", message: "x" }));
	await view.answer({ status: "done", library: libraryOf([entryOf(SHADE, true)]) });
	assert.ok(
		view
			.said()
			.includes(
				"Activity Maps could not confirm the save. No variable with code Shade9 is in the Project library yet. Check again before you save again."
			)
	);
	assert.equal(view.said().includes("Nothing was saved"), false);
	// Leaving now cannot promise that nothing was added.
	const leaving = () =>
		view
			.root()
			.findAll(node => node.type === "Dialog" && node.props.title === "Leave without saving this variable?")[0]
			.props.description;
	assert.match(leaving(), /has not confirmed the last save, so check the Library page/);
	assert.doesNotMatch(leaving(), /Nothing is added/);
	await view.press("Check again");
	assert.deepEqual(view.kinds(), ["create", "library", "library"]);
	await view.close();

	// Before anything is sent it can.
	view = await render(createProps({ initialDestination: { level: "project" } }));
	await view.type("Code", "Shade9");
	assert.equal(leaving(), "What you typed is lost. Nothing is added to the library.");
	await view.close();
});

test("a save that answers after the person left says so and does not take them back", async () => {
	const view = await render(createProps({ initialDestination: { level: "project" } }));
	await view.type("Code", "Shade9");
	await view.type("Question Text", "Shade at the site");
	await view.type("Data column", "Shade_Site");
	await view.type("Group", "Site specifics");
	await view.press("Save variable");
	await view.close();
	await act(async () =>
		run.calls.at(-1).resolve({
			status: "done",
			created: [{ client_key: "variable", variable: detailOf(SHADE, 1) }]
		})
	);
	assert.equal(run.toasts.at(-1).title, "Shade9 is in the Project library");
	assert.deepEqual(run.went, []);
});

test("a new variable saved while more was typed says so and opens its page only when asked", async () => {
	const view = await render(createProps({ initialDestination: { level: "project" } }));
	await view.type("Code", "Shade9");
	await view.type("Question Text", "Shade at the site");
	await view.type("Data column", "Shade_Site");
	await view.type("Group", "Site specifics");
	await view.press("Save variable");
	await view.type("Question Text", "Shade at the site, reworded");
	await view.answer({ status: "done", created: [{ client_key: "variable", variable: detailOf(SHADE, 1) }] });
	assert.equal(run.toasts.at(-1).title, "Shade9 is in the Project library");
	assert.deepEqual(run.went, [], "leaving would drop what was typed");
	assert.equal(view.value("Question Text"), "Shade at the site, reworded");
	const added = /Shade9 is in the Project library\. What you typed after you saved is not in it\./;
	const kept = "What you typed after you saved is lost. Shade9 stays in the Project library.";
	assert.match(view.said(), added);
	await view.ask(LIBRARY_HREF);
	assert.equal(view.leaving().props.description, kept);
	await view.keepEditing();

	// Saving again is refused for the code it took itself; that it was added is still said, with the way there.
	await view.press("Save variable");
	await view.answer(
		failure({
			code: "library_code_conflict",
			message: "Shade9 is already a code in the Project library. Choose another code.",
			codeConflict: { code: "Shade9", level: "project", existing_variable_id: SHADE.id }
		})
	);
	assert.match(view.error("Code"), /already a code/);
	assert.match(view.said(), added);
	await view.ask(LIBRARY_HREF);
	assert.equal(view.leaving().props.description, kept, "never that nothing was added");
	await view.keepEditing();

	// A second save that is not confirmed is said as well.
	await view.type("Code", "Shade10");
	await view.press("Save variable");
	await view.ask(LIBRARY_HREF);
	assert.equal(
		view.leaving().props.description,
		`${kept} Activity Maps has not confirmed the last save, so check the Library page before you add this variable again.`
	);
	await view.keepEditing();
	await view.answer(failure({ code: "library_invalid", message: "Refused." }));

	// Another one added the same way is said beside the first, not in its place.
	await view.press("Save variable");
	await view.type("Question Text", "Shade at the site, reworded again");
	const second = { ...detailOf(SHADE, 1), id: uuid(595) };
	await view.answer({ status: "done", created: [{ client_key: "variable", variable: second }] });
	assert.match(view.said(), added);
	assert.match(view.said(), /Shade10 is in the Project library\. What you typed after/);
	await view.ask(LIBRARY_HREF);
	assert.equal(view.leaving().props.description, `${kept} Shade10 stays in the Project library.`);
	await view.keepEditing();

	// Its page is one more way off this one, so what was typed since is asked about first.
	await view.press("Open Shade9");
	assert.deepEqual(run.went, []);
	assert.ok(view.leaving());
	await view.press("Leave without saving");
	assert.deepEqual(run.left, [`${VARIABLES_HREF}/${SHADE.id}`]);
	await view.close();
});

test("a save that was never confirmed is still said on leaving once a later one is refused", async () => {
	const view = await render(createProps({ initialDestination: { level: "project" } }));
	await view.type("Code", "Shade9");
	await view.type("Question Text", "Shade at the site");
	await view.type("Data column", "Shade_Site");
	await view.type("Group", "Site specifics");
	await view.press("Save variable");
	await view.reject(new TypeError("Failed to fetch"));
	await view.answer({ status: "done", library: libraryOf([entryOf(SHADE, true)]) });
	await view.press("Save variable");
	await view.answer(failure({ code: "library_invalid", message: "Refused." }));
	await view.ask(LIBRARY_HREF);
	assert.equal(
		view.leaving().props.description,
		"What you typed is lost. Activity Maps has not confirmed an earlier save, so check the Library page before you add this variable again."
	);
	await view.close();
});

test("a variable found after a lost reply opens at once, or asks first when more was typed since", async () => {
	for (const more of [false, true]) {
		const view = await render(createProps({ initialDestination: { level: "project" } }));
		await view.type("Code", "Shade9");
		await view.type("Question Text", "Shade at the site");
		await view.type("Data column", "Shade_Site");
		await view.type("Group", "Site specifics");
		await view.press("Save variable");
		await view.reject(new TypeError("Failed to fetch"));
		const found = variable(uuid(596), "Shade9", { label: "Shade at the site" }, { level: "project" });
		await view.answer({ status: "done", library: libraryOf([entryOf(found, true)]) });
		if (more) await view.type("Question Text", "Shade at the site, reworded");
		await view.press("Open Shade9");
		assert.deepEqual(run.went, more ? [] : [`${VARIABLES_HREF}/${found.id}`]);
		assert.equal(Boolean(view.leaving()), more);
		await view.close();
	}
});

/* ── The Library page's New variable ──────────────────────────────────────── */

test("New variable carries the level being looked at, when the person may add to it", async () => {
	assert.equal(carriedLevel("project", false), "project");
	assert.equal(carriedLevel(`site-${SITE.id}`, false), `site-${SITE.id}`);
	assert.equal(carriedLevel("site-", false), null, "a site needs its id");
	assert.equal(carriedLevel("organization", false), null, "only owners and admins add Organization variables");
	assert.equal(carriedLevel("organization", true), "organization");
	assert.equal(carriedLevel("universal", true), null, "nobody adds Universal variables here");
	assert.equal(carriedLevel(null, true), null);

	const href = `${VARIABLES_HREF}/new`;
	const shown = async (props, search) => {
		globalThis.__variableSearch = search;
		let tree;
		await act(async () => {
			tree = create(React.createElement(NewVariableLink, { href, ...props }));
		});
		const link = tree.root.findByType("ButtonLink");
		const result = [label(link), link.props.variant, link.props.href];
		await act(async () => tree.unmount());
		return result;
	};
	assert.deepEqual(await shown({ carryLevel: true, allowOrganization: false }, `level=site-${SITE.id}&q=shade`), [
		"New variable",
		"primary",
		`${href}?level=site-${SITE.id}`
	]);
	assert.deepEqual(await shown({ carryLevel: true, allowOrganization: false }, "level=organization"), [
		"New variable",
		"primary",
		href
	]);
	// The organization's page adds to its own library only, so it carries nothing.
	assert.deepEqual(await shown({ carryLevel: false, allowOrganization: true }, "level=universal"), [
		"New variable",
		"primary",
		href
	]);
	globalThis.__variableSearch = "";
});
