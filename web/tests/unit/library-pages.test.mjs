import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { load } from "./support.mjs";

/**
 * WEB-63: the New variable page and a variable's page give the editor the project's time zone, which a date or
 * time answer format writes into the variable. When the project read fails, the page says so rather than open
 * the editor with a guessed zone (web/AGENTS.md: a failed read is shown as one). Someone who may only read the
 * variable never sees the editor, so their page does not depend on that read.
 *
 * The pages run for real; the reads and the screens they render are replaced, and the returned tree is read.
 */

const state = { project: "ok", canEdit: true, level: "project", projectReads: 0 };
globalThis.__libraryPagesTest = state;
const src = new URL("../../src/", import.meta.url);
const VARIABLE = "7e640000-0000-4000-8000-000000000001";
const errors = JSON.stringify(new URL("lib/api/errors.ts", src).href);

const mocks = new Map([
	["server-only", ""],
	[
		"lib/api/workspace.ts",
		`import { ApiError } from ${errors};
		export const getProject = async () => {
			const state = globalThis.__libraryPagesTest;
			state.projectReads++;
			if (state.project === "fail") throw new ApiError("unknown", "retry");
			return { id: "project", timezone: "America/New_York" };
		};`
	],
	[
		"features/library/read.ts",
		`export const readLibrary = async () => ({ variables: [], sites: [] });
		export const readVariable = async (scope, scopeId, id) => ({
			id, level: globalThis.__libraryPagesTest.level, code: "Bench1", group: "Setting", section: "Setting",
			site_id: null, revision: 2, etag: '"library-variable:' + id + ':2"', settings: { label: "Bench in use" }
		});
		export const readVariableUsage = async () => ({
			can_edit: globalThis.__libraryPagesTest.canEdit, forms: [], templates: [], dependent_variables: []
		});`
	]
]);
const visuals = {
	"components/contour/Button.tsx": ["Button", "ButtonLink"],
	"components/contour/Island.tsx": ["Island"],
	"components/contour/PageHeader.tsx": ["PageHeader"],
	"components/contour/ScreenState.tsx": ["ScreenState"],
	"components/shell/LoadFailure.tsx": ["LoadFailure"],
	"features/library/NewVariableScreen.tsx": ["NewVariableScreen"],
	"features/library/VariableScreen.tsx": ["VariableScreen"]
};
for (const [path, names] of Object.entries(visuals))
	mocks.set(path, names.map(name => `export function ${name}() { return null; }`).join("\n"));

registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `library-pages-test:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const relative = url.startsWith(src.href)
			? url.slice(src.href.length)
			: url.replace(/^library-pages-test:/, "");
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

const { NewVariablePage } = await load("features/library/NewVariablePage.tsx");
const { VariablePage } = await load("features/library/VariablePage.tsx");
const { LoadFailure } = await load("components/shell/LoadFailure.tsx");
const { NewVariableScreen } = await load("features/library/NewVariableScreen.tsx");
const { VariableScreen } = await load("features/library/VariableScreen.tsx");

/** Every element of `type` in a returned tree, without rendering it. */
function found(node, type) {
	if (Array.isArray(node)) return node.flatMap(child => found(child, type));
	if (!node || typeof node !== "object") return [];
	return [...(node.type === type ? [node] : []), ...found(node.props?.children, type)];
}

const PROJECT = { scope: "project", org: "org", project: "project" };
const ORG = { scope: "organization", org: "org" };
const MANAGER = { projectManager: true, orgManager: false };

function reset(next = {}) {
	Object.assign(state, { project: "ok", canEdit: true, level: "project", projectReads: 0 }, next);
}

test("New variable opens the editor with the project's time zone", async () => {
	reset();
	const tree = await NewVariablePage({ place: PROJECT, scopeId: "project", abilities: MANAGER, level: null });
	const [screen] = found(tree, NewVariableScreen);
	assert.equal(screen?.props.timeZone, "America/New_York");
	assert.equal(found(tree, LoadFailure).length, 0);
});

test("New variable says the project could not be read instead of opening the editor in UTC", async () => {
	reset({ project: "fail" });
	const tree = await NewVariablePage({ place: PROJECT, scopeId: "project", abilities: MANAGER, level: null });
	assert.equal(found(tree, NewVariableScreen).length, 0, "no editor without the project's time zone");
	const [failure] = found(tree, LoadFailure);
	assert.equal(failure?.props.what, "the project");
});

test("an organization's New variable reads no project", async () => {
	reset({ project: "fail" });
	const tree = await NewVariablePage({
		place: ORG,
		scopeId: "org",
		abilities: { projectManager: false, orgManager: true },
		level: null
	});
	assert.equal(state.projectReads, 0);
	assert.equal(found(tree, NewVariableScreen)[0]?.props.timeZone, "UTC");
});

const variablePage = () =>
	VariablePage({ place: PROJECT, scopeId: "project", projectId: "project", placeName: "Park", variableId: VARIABLE });

test("a variable's page gives the editor the project's time zone", async () => {
	reset();
	const [screen] = found(await variablePage(), VariableScreen);
	assert.equal(screen?.props.timeZone, "America/New_York");
});

test("a variable's page says the project could not be read when the person could edit it", async () => {
	reset({ project: "fail" });
	const tree = await variablePage();
	assert.equal(found(tree, VariableScreen).length, 0, "no editor without the project's time zone");
	assert.equal(found(tree, LoadFailure)[0]?.props.what, "the project");
});

test("a variable's page still opens for someone who may only read it when the project read fails", async () => {
	reset({ project: "fail", canEdit: false });
	assert.equal(found(await variablePage(), VariableScreen).length, 1);
	reset({ project: "fail", level: "universal" });
	assert.equal(found(await variablePage(), VariableScreen).length, 1, "Universal is read-only for everyone");
});
