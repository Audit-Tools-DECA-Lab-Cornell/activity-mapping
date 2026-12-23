import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { act, create } from "react-test-renderer";
import ts from "typescript";

import { uuid } from "./fixtures.mjs";
import { ORG } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * WEB-69's template page for owners and admins: when Reload starts the editor again. The editor is stubbed, so each
 * start of it is counted. A page that already holds a newer version than the editor's content stands on (read after
 * one of its own saves, which another owner's later save reached first) starts it from that version at once;
 * otherwise Reload reads the page again and starts it from the version that read brings.
 */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = new URL("../../src/", import.meta.url);
const seen = { starts: 0, refreshes: 0, props: null };
globalThis.__editorScreen = seen;

const mocks = new Map([
	["next/navigation", "export const useRouter=()=>({refresh(){globalThis.__editorScreen.refreshes++},push(){}});"],
	[
		"features/library/TemplateEditor.tsx",
		`import React from "react";
		export function TemplateEditor(props) {
			globalThis.__editorScreen.props = props;
			React.useEffect(() => { globalThis.__editorScreen.starts++; }, []);
			return React.createElement("TemplateEditor", null);
		}`
	]
]);
registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `editor-screen-test:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const relative = url.startsWith(src.href)
			? url.slice(src.href.length)
			: url.replace(/^editor-screen-test:/, "");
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

const { TemplateEditorScreen } = await load("features/library/TemplateEditorScreen.tsx");

const TEMPLATE = uuid(900);
const version = revision => ({
	id: TEMPLATE,
	level: "organization",
	organization_id: ORG,
	name: "Shelter study",
	description: "",
	round: "standard",
	variable_count: 1,
	revision,
	etag: `"library-template:${TEMPLATE}:${revision}"`,
	variable_ids: [uuid(901)],
	created_at: "2026-12-23T12:00:00Z",
	updated_at: "2026-12-23T12:00:00Z"
});
const page = revision =>
	React.createElement(TemplateEditorScreen, {
		org: "deca",
		placeName: "DECA",
		library: { context: { organization_id: ORG, project_id: null }, sites: [], variables: [] },
		template: version(revision)
	});

async function open(revision) {
	seen.starts = 0;
	seen.refreshes = 0;
	let tree;
	await act(async () => {
		tree = create(page(revision));
	});
	return tree;
}

test("a page that already holds a newer version starts the editor from it at once on Reload", async () => {
	const tree = await open(2);
	assert.equal(seen.starts, 1);
	// The editor saved version 2; the page read after that save brought another owner's version 3.
	await act(async () => tree.update(page(3)));
	assert.equal(seen.starts, 1, "a version read after the editor's own save does not restart it");
	// The editor's next save was stale; Reload must not wait for a version the page already holds.
	await act(async () => seen.props.onReload({ revision: 2 }));
	assert.equal(seen.starts, 2);
	assert.equal(seen.refreshes, 1);
	await act(async () => tree.unmount());
});

test("otherwise Reload reads the page again and starts the editor from the newer version it brings", async () => {
	const tree = await open(2);
	await act(async () => seen.props.onReload({ revision: 2 }));
	assert.equal(seen.starts, 1, "nothing newer is on the page yet");
	assert.equal(seen.refreshes, 1);
	await act(async () => tree.update(page(3)));
	assert.equal(seen.starts, 2, "the version the read brought starts the editor");
	await act(async () => tree.update(page(4)));
	assert.equal(seen.starts, 2, "once only: a later version waits for the next Reload");
	await act(async () => tree.unmount());
});
