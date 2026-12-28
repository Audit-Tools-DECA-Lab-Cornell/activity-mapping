import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { load } from "./support.mjs";

const { historicalDefinition, readServed } = await load("features/forms/served.ts");
const { FORM_SCHEMA_VERSION, parseHistoricalDefinition, parseServedDefinition, isUnknownSchemaVersion } =
	await load("lib/forms/index.ts");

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

/** A published form saved before minimum ≤ maximum became an authoring rule. */
const inverted = {
	...janet,
	questions: [
		...janet.questions,
		{
			id: "people",
			code: "people",
			exportColumn: "people",
			act: "Record",
			label: "How many people?",
			kind: "number",
			required: false,
			options: [],
			min: 10,
			max: 2,
			source: "Test"
		}
	]
};

test("a stored form with inverted number bounds is still read for its records, but not opened for editing", () => {
	const version = { schema_version: FORM_SCHEMA_VERSION, definition: inverted };
	assert.throws(() => parseServedDefinition(FORM_SCHEMA_VERSION, inverted), /minimum greater than its maximum/);
	assert.equal(parseHistoricalDefinition(FORM_SCHEMA_VERSION, inverted).questions.length, janet.questions.length + 1);
	assert.equal(historicalDefinition(version), inverted);
	assert.equal(readServed(version).problem, "This form needs attention");
});

test("a historical read still refuses an unknown schema version and a fields-only definition", () => {
	assert.throws(() => parseHistoricalDefinition(2, janet), isUnknownSchemaVersion);
	assert.equal(historicalDefinition({ schema_version: 2, definition: janet }), null);
	assert.equal(
		historicalDefinition({ schema_version: FORM_SCHEMA_VERSION, definition: { fields: [{ code: "people" }] } }),
		null
	);
});
