import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import { FOLLOWS, PLAY_TYPE, RULE, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

const { CODE, codeProblem, groupProblem, LIBRARY_SETTING_KEYS, toLibrarySettings, variableQuestion } =
	await load("features/library/settings.ts");

/**
 * The API keeps settings only if its strict parse and re-dump give back exactly what was sent, so these tests
 * check the body against the contract the API is generated from: every key known, nothing `null`, nothing
 * missing, at every depth.
 */
const SCHEMAS = JSON.parse(readFileSync(new URL("../../../contracts/openapi.json", import.meta.url), "utf8")).components
	.schemas;

function problems(value, schema, path) {
	if (schema.$ref) return problems(value, SCHEMAS[schema.$ref.split("/").pop()], path);
	if (schema.anyOf) {
		const tries = schema.anyOf.map(branch => problems(value, branch, path));
		return tries.some(found => found.length === 0) ? [] : [`${path} fits none of its shapes: ${tries.flat()[0]}`];
	}
	// The schema lists null beside each optional setting; the API refuses it anyway.
	if (value === null || value === undefined) return [`${path} is ${value}`];
	if (schema.enum && !schema.enum.includes(value)) return [`${path} is not one of ${schema.enum}`];
	if (schema.const !== undefined && value !== schema.const) return [`${path} is not ${schema.const}`];
	switch (schema.type) {
		case "object": {
			if (typeof value !== "object" || Array.isArray(value)) return [`${path} is not an object`];
			const found = (schema.required ?? [])
				.filter(key => !(key in value))
				.map(key => `${path}.${key} is missing`);
			for (const [key, child] of Object.entries(value)) {
				const known = schema.properties?.[key] ?? (schema.additionalProperties || undefined);
				found.push(...(known ? problems(child, known, `${path}.${key}`) : [`${path}.${key} is not a setting`]));
			}
			return found;
		}
		case "array":
			if (!Array.isArray(value)) return [`${path} is not a list`];
			if (value.length < (schema.minItems ?? 0)) return [`${path} has too few items`];
			return value.flatMap((item, index) => problems(item, schema.items, `${path}[${index}]`));
		case "string":
			if (typeof value !== "string") return [`${path} is not text`];
			if (value.length < (schema.minLength ?? 0)) return [`${path} is too short`];
			if (schema.pattern && !new RegExp(schema.pattern).test(value)) return [`${path} breaks its pattern`];
			return [];
		case "integer":
			return Number.isInteger(value) ? [] : [`${path} is not a whole number`];
		case "number":
			return Number.isFinite(value) ? [] : [`${path} is not a number`];
		case "boolean":
			return typeof value === "boolean" ? [] : [`${path} is not true or false`];
		default:
			return [];
	}
}

const conforms = settings => problems(settings, SCHEMAS["LibrarySettings-Input"], "settings");

const TAG = {
	variableId: uuid(101),
	level: "project",
	code: "Old1",
	copiedRevision: 4,
	copiedAt: "2026-12-12T15:00:00.000Z",
	edited: true
};
const IDS = { age: uuid(501), zone: uuid(502), tags: uuid(503), play_type: "new:parent" };
const reference = id => IDS[id] ?? `unmapped:${id}`;

/** A choice question with every setting a choice can carry, and form-only keys the library must never see. */
const CHOICE = {
	id: "play_kind",
	code: "play_kind",
	exportColumn: "old_column",
	act: "Play",
	label: "Play kind",
	hint: "Pick the closest",
	kind: "one",
	options: [
		{ code: "run", label: "Running", note: "not a setting" },
		{ code: "jump", label: "Jumping" }
	],
	columns: 2,
	required: false,
	dependsOn: {
		kind: "any",
		of: [
			{ kind: "answered", question: "age" },
			{
				kind: "all",
				of: [
					{ kind: "equals", question: "zone", option: "zone" },
					{ kind: "any", of: [{ kind: "includes", question: "tags", option: "age" }] }
				]
			}
		]
	},
	openedBy: "Shown because of the zone",
	dynamicFrom: {
		question: "play_type",
		sets: {
			physical: {
				code: "physical_kinds",
				exportColumn: "old_column",
				label: "Physical",
				options: [{ code: "run", label: "Running", extra: true }]
			}
		}
	},
	source: "Added in Activity Maps — no workbook row",
	librarySource: TAG,
	protocolFlag: "Check with the protocol lead",
	placeholder: ""
};

test("only library settings are sent: form-only fields and stray keys stay in the form", () => {
	const settings = toLibrarySettings(CHOICE, { exportColumn: CHOICE.id, reference });
	for (const key of ["id", "code", "act", "librarySource"]) assert.equal(key in settings, false, key);
	assert.deepEqual(
		Object.keys(settings).filter(key => !LIBRARY_SETTING_KEYS.includes(key)),
		[]
	);
	assert.deepEqual(conforms(settings), []);
	// A question spread as it is would be refused: the check above is what keeps it out.
	assert.notDeepEqual(conforms({ ...CHOICE, exportColumn: CHOICE.id }), []);
});

test("the settings the web sends are exactly the settings the contract accepts", () => {
	assert.deepEqual([...LIBRARY_SETTING_KEYS].sort(), Object.keys(SCHEMAS["LibrarySettings-Input"].properties).sort());
	assert.equal(CODE.source, SCHEMAS.Code.pattern);
});

test("the data column is the one given, the question's ID when saved from a form, for every option set too", () => {
	const settings = toLibrarySettings(CHOICE, { exportColumn: "play_kind", reference });
	assert.equal(settings.exportColumn, "play_kind");
	assert.deepEqual(
		Object.values(settings.dynamicFrom.sets).map(set => set.exportColumn),
		["play_kind"]
	);
	assert.equal(CHOICE.exportColumn, "old_column");
	assert.equal(CHOICE.dynamicFrom.sets.physical.exportColumn, "old_column");
});

test("every display rule question, however deeply nested, and the question answers follow go through reference", () => {
	const settings = toLibrarySettings(CHOICE, { exportColumn: CHOICE.id, reference });
	assert.deepEqual(settings.dependsOn, {
		kind: "any",
		of: [
			{ kind: "answered", question: uuid(501) },
			{
				kind: "all",
				of: [
					{ kind: "equals", question: uuid(502), option: "zone" },
					{ kind: "any", of: [{ kind: "includes", question: uuid(503), option: "age" }] }
				]
			}
		]
	});
	assert.equal(settings.dynamicFrom.question, "new:parent");
	// Prose and answer codes are never references, even when they spell a question's ID.
	assert.equal(settings.openedBy, "Shown because of the zone");
	assert.deepEqual(Object.keys(settings.dynamicFrom.sets), ["physical"]);
	// The question itself still names form questions.
	assert.equal(CHOICE.dependsOn.of[1].of[1].of[0].question, "tags");
});

test("options and option sets are rebuilt with exactly their own keys", () => {
	const settings = toLibrarySettings(CHOICE, { exportColumn: CHOICE.id, reference });
	assert.deepEqual(settings.options, [
		{ code: "run", label: "Running" },
		{ code: "jump", label: "Jumping" }
	]);
	assert.deepEqual(settings.dynamicFrom.sets, {
		physical: {
			code: "physical_kinds",
			exportColumn: "play_kind",
			label: "Physical",
			options: [{ code: "run", label: "Running" }]
		}
	});
});

test("unset, empty and null settings are left out; false and zero are kept", () => {
	const settings = toLibrarySettings(
		{
			id: "count",
			code: "count",
			exportColumn: "count",
			act: "Record",
			label: "Count",
			kind: "number",
			numberMode: "integer",
			min: 0,
			max: Number.NaN,
			required: false,
			options: [],
			hint: "",
			placeholder: null,
			openedBy: undefined,
			optionsPending: "",
			source: "Unit test"
		},
		{ exportColumn: "count", reference }
	);
	assert.deepEqual(settings, {
		label: "Count",
		exportColumn: "count",
		kind: "number",
		source: "Unit test",
		required: false,
		numberMode: "integer",
		min: 0
	});
	// What is sent survives JSON unchanged: no undefined to drop, no number to turn into null.
	assert.deepEqual(JSON.parse(JSON.stringify(settings)), settings);
	assert.deepEqual(conforms(settings), []);
});

test("an empty option list is sent only for a choice; a choice keeps one it was given", () => {
	const base = { id: "q", code: "q", exportColumn: "q", act: "Record", label: "Q", source: "Unit test" };
	const context = { exportColumn: "q", reference };
	assert.equal("options" in toLibrarySettings({ ...base, kind: "text", options: [] }, context), false);
	assert.deepEqual(
		toLibrarySettings({ ...base, kind: "many", options: [], optionsPending: "Awaiting the list" }, context).options,
		[]
	);
	assert.equal("options" in toLibrarySettings({ ...base, kind: "one" }, context), false);
});

test("a date or time keeps only the order and clock the question was given", () => {
	const question = {
		id: "seen_at",
		code: "seen_at",
		exportColumn: "seen_at",
		act: "Record",
		label: "Seen at",
		kind: "dateTime",
		valueSource: "captureTime",
		dateTime: { mode: "date", dateFormat: "dayFirst", timeZone: "America/New_York", stray: 1 },
		source: "Unit test"
	};
	const settings = toLibrarySettings(question, { exportColumn: "seen_at", reference });
	assert.deepEqual(settings.dateTime, { mode: "date", dateFormat: "dayFirst", timeZone: "America/New_York" });
	assert.deepEqual(conforms(settings), []);
	const plain = toLibrarySettings(
		{ ...question, dateTime: { mode: "time", timeZone: "UTC" } },
		{ exportColumn: "seen_at", reference }
	);
	assert.deepEqual(plain.dateTime, { mode: "time", timeZone: "UTC" });
});

test("text settings, an observer role and the rest pass the contract as sent", () => {
	const settings = toLibrarySettings(
		{
			id: "observer",
			code: "observer",
			exportColumn: "observer",
			act: "Record",
			label: "Observer",
			kind: "text",
			role: "observer",
			valueSource: "manual",
			maxLength: 40,
			rows: 2,
			placeholder: "Initials",
			source: "Unit test"
		},
		{ exportColumn: "observer", reference }
	);
	assert.deepEqual(settings, {
		label: "Observer",
		exportColumn: "observer",
		kind: "text",
		source: "Unit test",
		role: "observer",
		valueSource: "manual",
		placeholder: "Initials",
		rows: 2,
		maxLength: 40
	});
	assert.deepEqual(conforms(settings), []);
});

test("a variable becomes an untagged question whose rule still names variables, and back unchanged", () => {
	for (const original of [RULE, FOLLOWS, PLAY_TYPE]) {
		const question = variableQuestion(original);
		assert.equal("librarySource" in question, false);
		assert.equal(question.id, original.settings.exportColumn);
		assert.equal(question.code, original.code);
		assert.equal(question.act, original.section);
		const back = toLibrarySettings(question, { exportColumn: question.id, reference: id => id });
		assert.deepEqual(back, original.settings, original.code);
	}
	// The rule and the answer list keep PlayType1's UUID: there is no form to translate it to.
	assert.equal(variableQuestion(RULE).dependsOn.question, PLAY_TYPE.id);
	assert.equal(variableQuestion(FOLLOWS).dynamicFrom.question, PLAY_TYPE.id);

	const stamped = variable(
		uuid(140),
		"Seen1",
		{
			label: "Seen at",
			exportColumn: "Seen_At",
			kind: "dateTime",
			dateTime: { mode: "dateTime", timeZone: "UTC" },
			required: true,
			hint: null
		},
		{ level: "project" }
	);
	const { hint, ...stored } = stamped.settings;
	assert.equal(hint, null);
	assert.deepEqual(
		toLibrarySettings(variableQuestion(stamped), { exportColumn: "Seen_At", reference: id => id }),
		stored
	);
});

test("a code starts with a letter and holds up to 100 letters, digits, - or _", () => {
	for (const good of ["Age1", "a", "Play-Type_2", `A${"b".repeat(99)}`]) assert.equal(codeProblem(good), null, good);
	for (const bad of ["1st_choice", "", "_age", "age 1", "age1\n", "Åge", `A${"b".repeat(100)}`])
		assert.equal(codeProblem(bad), "Start with a letter, then use letters, digits, - or _ (up to 100).", bad);
});

test("a group holds 1 to 100 characters once trimmed, counted as the API counts them", () => {
	// "𝔤" is one character but two UTF-16 code units, so a count of code units would refuse this group.
	for (const good of ["Site specifics", "  Play  ", "x", "𝔤".repeat(100), `  ${"g".repeat(100)}  `])
		assert.equal(groupProblem(good), null, good);
	for (const bad of ["", "   ", "g".repeat(101)]) assert.equal(groupProblem(bad), "Use 1 to 100 characters.", bad);
});
