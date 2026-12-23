/**
 * Renders the library's screens, and the form editor around "Save to library", with the real rules behind them.
 * Only the Server Actions, the router, the leave guard, the toast, the collector view, the question list, the
 * library panel and Contour's look are replaced. Every action waits until the test answers it, so a test decides
 * whether the library answered, refused, or the answer was lost, and what the person did meanwhile.
 */
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

import React from "react";
import { act, create } from "react-test-renderer";
import ts from "typescript";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = callback => {
	callback(0);
	return 0;
};

/** What the screens did: calls sent, toasts shown, places gone to, how often the page was read again, focus moves. */
export const run = { calls: [], toasts: [], went: [], refreshed: [], focused: [] };
globalThis.__libraryScreens = run;

const src = new URL("../../src/", import.meta.url);
const unrecognized = new URL(
	"../../node_modules/next/dist/client/components/unrecognized-action-error.js",
	import.meta.url
).href;

/** Each named action as a call the test answers. */
const actions = names =>
	names
		.map(
			name =>
				`export const ${name}=input=>new Promise((resolve,reject)=>globalThis.__libraryScreens.calls.push({name:"${name}",input,resolve,reject}));`
		)
		.join("\n");
/** The parts of a component's props that it renders, in reading order. */
const PARTS = {
	Dialog: "...(p.open===false?[]:[p.title,p.description,p.children,p.footer])",
	Field: "p.label,p.children,p.error",
	Island: "p.title,p.actions,p.children",
	Note: "p.title,p.children",
	PageHeader: "p.title,p.titleAddon,p.actions"
};
const elements = names =>
	`import React from "react"; ${names
		.map(
			name =>
				`export const ${name}=p=>React.createElement(React.Fragment,null,p.trigger,React.createElement("${name}",p,${PARTS[name] ?? "p.children"}));`
		)
		.join(" ")}`;

const mocks = new Map([
	[
		"next/navigation",
		`export { unstable_isUnrecognizedActionError } from ${JSON.stringify(unrecognized)};
		const t=globalThis.__libraryScreens;
		const router={push:href=>t.went.push(href),replace:href=>t.went.push(href),refresh:()=>t.refreshed.push(1)};
		export const useRouter=()=>router;`
	],
	["components/contour/Toast.tsx", "export const useToast=()=>t=>globalThis.__libraryScreens.toasts.push(t);"],
	[
		"features/shell/useLeaveGuard.ts",
		// Holds where the person asked to go, as the real guard does; `askToLeave` follows a link.
		`import {useState} from "react";
		export const useLeaveGuard=dirty=>{const {went}=globalThis.__libraryScreens; const [leavingTo,ask]=useState(null);
		globalThis.__askToLeave=href=>dirty?ask(href):went.push(href);
		return {leavingTo,stay:()=>ask(null),leave:()=>{ask(null); if(leavingTo) went.push(leavingTo);},go:href=>went.push(href)};};`
	],
	[
		"features/library/actions.ts",
		actions([
			"createVariablesAction",
			"replaceVariableAction",
			"checkReplaceAction",
			"deleteVariableAction",
			"checkVariableAction",
			"readScopeLibraryAction",
			"readEditorLibraryAction"
		])
	],
	["features/forms/actions.ts", actions(["saveDraftAction", "readDraftAction", "startDraftAction"])],
	["features/forms/CollectorPreview.tsx", elements(["CollectorPreview"])],
	["features/forms/QuestionList.tsx", elements(["QuestionList"])],
	["features/forms/AddQuestionDialog.tsx", elements(["AddQuestionDialog"])],
	[
		"features/library/LibraryPanel.tsx",
		`${elements(["LibraryPanel"])} export const usePickerState=()=>({state:{},update(){},reset(){}});`
	],
	["lib/useMediaQuery.ts", "export const useMediaQuery=()=>true;"]
]);
for (const [file, names] of Object.entries({
	Button: ["Button", "ButtonLink"],
	Checkbox: ["Checkbox"],
	Dialog: ["Dialog", "DialogClose"],
	FactsList: ["FactsList"],
	Field: ["Field"],
	Icon: ["Icon"],
	IconButton: ["IconButton"],
	Island: ["Island"],
	Mono: ["Mono"],
	Note: ["Note"],
	PageHeader: ["PageHeader"],
	RadioRows: ["RadioRows"],
	ScreenState: ["ScreenState"],
	Segmented: ["Segmented"],
	Select: ["Select"],
	StateBadge: ["StateBadge"],
	TextInput: ["TextInput"],
	TextLink: ["TextLink"]
}))
	mocks.set(`components/contour/${file}.tsx`, elements(names));

registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `library-screens:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const path = url.startsWith(src.href) ? url.slice(src.href.length) : url.replace(/^library-screens:/, "");
		if (mocks.has(path)) return { format: "module", source: mocks.get(path), shortCircuit: true };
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

export const text = node =>
	(typeof node === "string" ? node : (node?.children ?? []).map(text).join(" "))
		.replace(/\s+/g, " ")
		.replace(/ ([,.?:])/g, "$1")
		.trim();
const label = node => [node.props.children].flat(Infinity).join("");

/** The controls a test uses, found by the words a person reads, on the whole screen or inside one dialog. */
function controls(tree, root = tree.root) {
	const all = type => root.findAll(node => node.type === type);
	const field = name => all("Field").find(node => node.props.label === name);
	const input = (name, type) => field(name).findByType(type).props;
	const view = {
		said: () => text(root),
		notes: () => all("Note").map(text),
		status: () => text(root.findAll(node => node.type === "p" && node.props.role === "status")[0]),
		links: () => all("TextLink").map(node => [text(node), node.props.href]),
		buttons: () => all("Button").map(label),
		button: words => all("Button").find(node => label(node) === words)?.props,
		/** A press on a busy or disabled button does nothing, as on the page. */
		press: words =>
			act(async () => {
				const { busy, disabled, onClick } = view.button(words);
				if (!busy && !disabled) onClick();
			}),
		error: name => field(name)?.props.error,
		value: name => input(name, "TextInput").value,
		type: (name, value) => act(async () => input(name, "TextInput").onChange({ target: { value } })),
		choice: name => input(name, "Select").value,
		choose: (name, value) => act(async () => input(name, "Select").onChange({ target: { value } })),
		/** The open dialog whose title starts so, or undefined. */
		dialog: title => {
			const node = all("Dialog").find(each => each.props.open !== false && each.props.title.startsWith(title));
			return node && controls(tree, node);
		},
		/** Opens or closes a dialog as its trigger, its cross or Escape does. */
		toggle: (title, open) =>
			act(async () =>
				all("Dialog")
					.find(each => each.props.title.startsWith(title))
					.props.onOpenChange(open)
			),
		only: type => all(type)[0]?.props,
		/** The person leaves the page: Back, or a link the page does not hold. */
		close: () => act(async () => tree.unmount())
	};
	return view;
}

/**
 * Starts a test on a screen of its own. React counts every unanswered action as one, so calls that earlier tests
 * left open are answered first.
 */
export async function open(element) {
	await act(async () => run.calls.forEach(call => call.reject(new Error("Signed out"))));
	for (const list of Object.values(run)) list.length = 0;
	let tree;
	await act(async () => {
		tree = create(element, {
			createNodeMock: node => ({
				querySelector: () => null,
				focus: () => run.focused.push(node.props["aria-label"] ?? label(node))
			})
		});
	});
	return controls(tree);
}

/** Follows a link on the page. */
export const askToLeave = href => act(async () => globalThis.__askToLeave(href));

export const sent = () => run.calls.map(call => call.name);
export const answer = (result, call = run.calls.at(-1)) => act(async () => call.resolve(result));
/** The connection drops: the action may have run, and its answer never reaches the page. */
export const lose = (call = run.calls.at(-1)) => act(async () => call.reject(new TypeError("Failed to fetch")));

/** Another page's action, still unanswered; call the result to answer it. */
export async function elsewhere() {
	let begin, done, tree;
	const Elsewhere = () => {
		[, begin] = React.useTransition();
		return null;
	};
	await act(async () => {
		tree = create(React.createElement(Elsewhere));
	});
	await act(async () => begin(() => new Promise(resolve => (done = resolve))));
	return async () => {
		await act(async () => done());
		await act(async () => tree.unmount());
	};
}
