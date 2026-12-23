import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import React from "react";
import { act, create } from "react-test-renderer";

import { AGE1, AGE2, entry, library } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * The form editor's one library read (`useEditorLibrary`), with only the Server Action replaced: each call
 * waits until the test answers it, so the order of answers is the test's to choose. Next's own
 * `UnrecognizedActionError` is used as it is, as in action-rejection.test.mjs.
 */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = new URL("../../src/", import.meta.url);
const calls = [];
globalThis.__editorLibraryCalls = calls;
const unrecognized = new URL(
	"../../node_modules/next/dist/client/components/unrecognized-action-error.js",
	import.meta.url
).href;
const ACTION =
	"export const readEditorLibraryAction = input => new Promise((resolve, reject) => globalThis.__editorLibraryCalls.push({ input, resolve, reject }));";
registerHooks({
	resolve(specifier, context, next) {
		if (specifier === "next/navigation") return { url: "read-test:next-navigation", shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url === "read-test:next-navigation")
			return {
				format: "module",
				shortCircuit: true,
				source: `export { unstable_isUnrecognizedActionError } from ${JSON.stringify(unrecognized)};`
			};
		if (url === new URL("features/library/actions.ts", src).href)
			return { format: "module", shortCircuit: true, source: ACTION };
		return next(url, context);
	}
});

const { useEditorLibrary } = await load("features/library/useEditorLibrary.ts");
const { SIGNED_OUT_REPLY } = await load("lib/auth/signed-out-reply.ts");
const { UnrecognizedActionError } = await import(unrecognized);

const FIRST = library([entry(AGE1, 0)]);
const SECOND = library([entry(AGE1, 1)]);
const THIRD = library([entry(AGE1, 1), entry(AGE2, 0)]);
const FAILURE = { code: "unavailable", kind: "retry", message: "The library did not answer." };

/** The hook in a component; `editor.library` is what it returned last. */
async function editorRead() {
	calls.length = 0;
	const editor = { library: null };
	function Probe() {
		editor.library = useEditorLibrary("org", "proj");
		return null;
	}
	let tree;
	await act(async () => {
		tree = create(React.createElement(Probe));
	});
	editor.run = fn => act(async () => fn(editor.library));
	editor.answer = (call, result) => act(async () => call.resolve(result));
	editor.reject = (call, error) => act(async () => call.reject(error));
	editor.close = () => act(async () => tree.unmount());
	return editor;
}

test("nothing is read until a source line or the panel asks, and then once", async () => {
	const editor = await editorRead();
	assert.deepEqual(editor.library.load, { status: "idle" });
	// A save before anything was read has no counts on screen to refresh.
	await editor.run(library => library.refreshIfRead());
	assert.equal(calls.length, 0);

	await editor.run(library => library.ensure());
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0].input, { org: "org", project: "proj" });
	assert.deepEqual(editor.library.load, { status: "loading" });
	await editor.answer(calls[0], { status: "done", library: FIRST });
	assert.deepEqual(editor.library.load, { status: "done", library: FIRST });

	// Read once per page: another source line, or opening the panel, asks nothing more.
	await editor.run(library => library.ensure());
	await editor.run(library => library.ensure({ retry: true }));
	assert.equal(calls.length, 1);
	await editor.close();
});

test("a read again keeps the list on screen while only its counts wait, then takes the new answer", async () => {
	const editor = await editorRead();
	await editor.run(library => library.ensure());
	await editor.answer(calls[0], { status: "done", library: FIRST });

	await editor.run(library => library.refreshIfRead());
	assert.equal(calls.length, 2);
	assert.deepEqual(editor.library.load, { status: "done", library: FIRST, refreshing: true });
	await editor.answer(calls[1], { status: "done", library: SECOND });
	assert.deepEqual(editor.library.load, { status: "done", library: SECOND });
	await editor.close();
});

test("a failed read again keeps the variables, says the counts are unknown, and opening the panel tries again", async () => {
	const editor = await editorRead();
	await editor.run(library => library.ensure());
	await editor.answer(calls[0], { status: "done", library: FIRST });
	await editor.run(library => library.refreshIfRead());
	await editor.answer(calls[1], { status: "failed", failure: FAILURE });
	assert.deepEqual(editor.library.load, { status: "done", library: FIRST, refreshFailure: FAILURE });

	// A source line shown later waits for its own Try again.
	await editor.run(library => library.ensure());
	assert.equal(calls.length, 2);
	// Opening "Add from library" reads again, so its rows never show the count from before as current.
	await editor.run(library => library.ensure({ retry: true }));
	assert.equal(calls.length, 3);
	assert.deepEqual(editor.library.load, { status: "done", library: FIRST, refreshing: true });
	await editor.answer(calls[2], { status: "done", library: SECOND });
	assert.deepEqual(editor.library.load, { status: "done", library: SECOND });
	await editor.close();
});

test("variables this page just created join the list on screen, and the read again keeps them", async () => {
	const editor = await editorRead();
	// Before the first read there is no list to add to; the read lists them anyway.
	await editor.run(library => library.adopt([AGE2]));
	assert.deepEqual(editor.library.load, { status: "idle" });
	await editor.run(library => library.ensure());
	await editor.answer(calls[0], { status: "done", library: FIRST });

	await editor.run(library => {
		library.adopt([AGE2, AGE1]);
		library.refresh();
	});
	// Each once, unused, ready for its source line; one already listed is left as it is.
	assert.deepEqual(editor.library.load, {
		status: "done",
		library: { ...FIRST, variables: [...FIRST.variables, { variable: AGE2, used_in_forms: 0, can_edit: true }] },
		refreshing: true
	});
	// A read again that fails keeps them; one that answers replaces the list with the library's own.
	await editor.answer(calls[1], { status: "failed", failure: FAILURE });
	assert.equal(editor.library.load.library.variables.length, 2);
	await editor.run(library => library.refresh());
	await editor.answer(calls[2], { status: "done", library: THIRD });
	assert.deepEqual(editor.library.load, { status: "done", library: THIRD });
	await editor.close();
});

test("an answer that predates a newer read never overwrites it, whichever comes back first", async () => {
	const editor = await editorRead();
	await editor.run(library => library.ensure());
	await editor.answer(calls[0], { status: "done", library: FIRST });

	// Two saves in a row: the first read again is still on its way when the second starts.
	await editor.run(library => library.refreshIfRead());
	await editor.run(library => library.refreshIfRead());
	assert.equal(calls.length, 3);
	await editor.answer(calls[1], { status: "done", library: SECOND });
	assert.deepEqual(editor.library.load, { status: "done", library: FIRST, refreshing: true }, "still waiting");
	await editor.answer(calls[2], { status: "done", library: THIRD });
	assert.deepEqual(editor.library.load, { status: "done", library: THIRD });

	// And the other way round: the older answer arrives last, and is dropped.
	await editor.run(library => library.refresh());
	await editor.run(library => library.refresh());
	await editor.answer(calls[4], { status: "done", library: SECOND });
	await editor.answer(calls[3], { status: "failed", failure: FAILURE });
	assert.deepEqual(editor.library.load, { status: "done", library: SECOND });
	await editor.close();
});

test("a call that never came back is a failed read; only a page older than Activity Maps cannot try again", async () => {
	const editor = await editorRead();
	await editor.run(library => library.ensure());
	await editor.reject(calls[0], new TypeError("Failed to fetch"));
	assert.deepEqual(editor.library.load, {
		status: "failed",
		failure: { code: "unknown", kind: "retry", message: "Check the connection and try again." }
	});

	// Signed out: the reason says so, and trying again works once the person signs in.
	await editor.run(library => library.ensure({ retry: true }));
	assert.equal(calls.length, 2);
	await editor.reject(calls[1], new Error(SIGNED_OUT_REPLY));
	assert.equal(editor.library.load.failure.kind, "retry");
	assert.equal(
		editor.library.load.failure.message,
		"You were signed out. Open Activity Maps in another tab, sign in, then try again here."
	);

	// Activity Maps was updated: only a reload helps, so the failure is not one to try again.
	await editor.run(library => library.refresh());
	await editor.reject(calls[2], new UnrecognizedActionError('Server Action "40ab" was not found'));
	assert.equal(editor.library.load.failure.kind, "rejected");
	assert.equal(
		editor.library.load.failure.message,
		"Activity Maps was updated while this page was open. Reload the page and try again."
	);
	await editor.close();
});
