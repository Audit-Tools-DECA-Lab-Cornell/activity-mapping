import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { load } from "./support.mjs";

const { readServed } = await load("features/forms/served.ts");
const { FORM_SCHEMA_VERSION } = await load("lib/forms/index.ts");

const janet = JSON.parse(readFileSync(new URL("../../../contracts/forms/janet-test-v1.json", import.meta.url), "utf8"));
const UPDATE = "Update Activity Mapper to use this form";

test("a version served at the current schema version opens", () => {
	const version = { schema_version: FORM_SCHEMA_VERSION, definition: janet };
	assert.deepEqual(readServed(version), { definition: janet, problem: null });
});

test("a version served with schema version 2 shows the update sentence instead of the editor", () => {
	const version = { schema_version: 2, definition: janet };
	assert.deepEqual(readServed(version), { definition: null, problem: UPDATE });
});

test("a version served with no schema version, or a newer one, shows the update sentence", () => {
	for (const schema_version of [undefined, null, "3", FORM_SCHEMA_VERSION + 1])
		assert.equal(readServed({ schema_version, definition: janet }).problem, UPDATE);
});

test("a fields-only definition at the current schema version needs attention and is not read", () => {
	const version = {
		schema_version: FORM_SCHEMA_VERSION,
		definition: { version: "shell-v1", fields: [{ code: "people", type: "integer" }] }
	};
	assert.deepEqual(readServed(version), { definition: null, problem: "This form needs attention" });
});
