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
 * WEB-70's New form dialog with the page's pieces stubbed: which template "Start from" holds as the list the page
 * read changes under it. A "Start a form from this" link whose first read failed still opens on its template once
 * Try again has read the list; the person's own choice is never replaced by a list read again.
 */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = new URL("../../src/", import.meta.url);
const sent = [];
globalThis.__newForm = { sent };

const mocks = new Map([
	[
		"next/navigation",
		'export const useRouter=()=>({push(){},refresh(){}}); export const usePathname=()=>"/o/deca/p/fall-study/forms"; export const unstable_isUnrecognizedActionError=()=>false;'
	],
	["components/contour/Toast.tsx", "export const useToast=()=>()=>{};"],
	[
		"features/forms/actions.ts",
		'export const createFormAction = async input => { globalThis.__newForm.sent.push(input); return { status: "done", version: input.code + "-v1" }; };'
	]
]);
const visuals = {
	"components/contour/Button.tsx": ["Button"],
	"components/contour/Dialog.tsx": ["Dialog", "DialogClose"],
	"components/contour/Field.tsx": ["Field"],
	"components/contour/Note.tsx": ["Note"],
	"components/contour/RadioRows.tsx": ["RadioRows"],
	"components/contour/TextInput.tsx": ["TextInput"]
};
for (const [path, names] of Object.entries(visuals))
	mocks.set(
		path,
		`import React from "react"; ${names
			.map(
				name =>
					`export const ${name}=p=>${name === "Dialog" ? "p.open === false ? null :" : ""} React.createElement("${name}",p,...[p.children,p.footer].filter(x=>x!==undefined));`
			)
			.join("\n")}`
	);
registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `new-form-test:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const relative = url.startsWith(src.href) ? url.slice(src.href.length) : url.replace(/^new-form-test:/, "");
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

const { NewFormDialog } = await load("features/forms/NewFormDialog.tsx");

const TEMPLATE = {
	id: uuid(800),
	level: "organization",
	organization_id: ORG,
	name: "Shelter study",
	description: "",
	round: "standard",
	variable_count: 2,
	revision: 1,
	etag: `"library-template:${uuid(800)}:1"`
};
const OTHER = { ...TEMPLATE, id: uuid(801), name: "Another study", etag: `"library-template:${uuid(801)}:1"` };
const FAILED = { status: "failed", message: "Activity Maps cannot be reached right now." };
const listed = (...templates) => ({ status: "done", templates });

function dialog(templates, initialTemplate) {
	return React.createElement(NewFormDialog, {
		org: "deca",
		project: "fall-study",
		templates,
		initialTemplate,
		takenCodes: []
	});
}
const startFrom = tree => tree.root.findByType("RadioRows").props;

test("a link whose first read failed opens on its template once Try again has read the list", async () => {
	let tree;
	await act(async () => {
		tree = create(dialog(FAILED, TEMPLATE.id));
	});
	assert.equal(startFrom(tree).value, "blank", "only Blank can be offered while the list cannot be read");
	await act(async () => tree.update(dialog(listed(OTHER, TEMPLATE), TEMPLATE.id)));
	assert.equal(startFrom(tree).value, TEMPLATE.id);
	await act(async () => tree.unmount());
});

test("the person's own choice stays when the list is read again", async () => {
	let tree;
	await act(async () => {
		tree = create(dialog(listed(OTHER, TEMPLATE), TEMPLATE.id));
	});
	assert.equal(startFrom(tree).value, TEMPLATE.id);
	await act(async () => startFrom(tree).onValueChange("blank"));
	await act(async () => tree.update(dialog(listed(OTHER, TEMPLATE), TEMPLATE.id)));
	assert.equal(startFrom(tree).value, "blank");
	await act(async () => tree.unmount());
});

test("a chosen template that leaves the list gives way to the first choice, never to a stale one", async () => {
	let tree;
	await act(async () => {
		tree = create(dialog(listed(OTHER, TEMPLATE), OTHER.id));
	});
	await act(async () => startFrom(tree).onValueChange(TEMPLATE.id));
	assert.equal(startFrom(tree).value, TEMPLATE.id);
	await act(async () => tree.update(dialog(listed(OTHER), OTHER.id)));
	assert.equal(startFrom(tree).value, OTHER.id);
	await act(async () => tree.unmount());
});
