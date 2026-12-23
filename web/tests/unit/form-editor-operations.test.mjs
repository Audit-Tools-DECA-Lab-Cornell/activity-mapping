import assert from "node:assert/strict";
import test from "node:test";

import { load } from "./support.mjs";

const { moveQuestion, renameQuestion, questionIdColumns } = await load("features/forms/operations.ts");
const { tagQuestion, updateQuestion } = await load("features/forms/raw.ts");
const { formDefinitionSchema } = await load("lib/forms/index.ts");
const { blankDefinition } = await load("features/forms/starter.ts");
const question = (id, extra = {}) => ({
	id,
	code: id,
	exportColumn: `old_${id}`,
	label: id,
	kind: "one",
	act: "Record",
	options: [
		{ code: "yes", label: "Yes" },
		{ code: "no", label: "No" }
	],
	source: "test",
	...extra
});
const fixture = () => ({
	...blankDefinition("ordering", "Ordering"),
	questions: [
		question("parent"),
		question("child", {
			dependsOn: {
				kind: "all",
				of: [
					{ kind: "answered", question: "parent" },
					{ kind: "any", of: [{ kind: "equals", question: "parent", option: "yes" }] }
				]
			},
			dynamicFrom: {
				question: "parent",
				sets: {
					yes: {
						code: "yes_set",
						exportColumn: "old_yes",
						label: "Yes details",
						options: [{ code: "first", label: "First" }]
					}
				}
			}
		}),
		question("independent")
	]
});

test("moving an independent question preserves authored values and the original definition", () => {
	const before = fixture();
	const result = moveQuestion(before, "independent", 0);
	assert.equal(result.ok, true);
	assert.deepEqual(
		result.raw.questions.map(q => q.id),
		["independent", "parent", "child"]
	);
	assert.deepEqual(
		before.questions.map(q => q.id),
		["parent", "child", "independent"]
	);
	assert.deepEqual(result.raw.questions[2], before.questions[1]);
});

test("moving either side of a visibility or dynamic dependency refuses an invalid order", () => {
	for (const [id, at] of [
		["child", 0],
		["parent", 2]
	]) {
		const result = moveQuestion(fixture(), id, at);
		assert.equal(result.ok, false);
		assert.match(result.problem, /after.*parent.*uses that answer/);
	}
	const dynamicOnly = fixture();
	delete dynamicOnly.questions[1].dependsOn;
	assert.equal(moveQuestion(dynamicOnly, "child", 0).ok, false);
});

test("renaming a parent updates every nested condition and dynamic reference atomically", () => {
	const before = fixture();
	const result = renameQuestion(before, "parent", "renamed_parent");
	assert.equal(result.ok, true);
	assert.equal(result.id, "renamed_parent");
	const child = result.raw.questions[1];
	assert.equal(child.dependsOn.of[0].question, "renamed_parent");
	assert.equal(child.dependsOn.of[1].of[0].question, "renamed_parent");
	assert.equal(child.dynamicFrom.question, "renamed_parent");
	assert.equal(before.questions[1].dynamicFrom.question, "parent");
	assert.equal(result.raw.questions[0].exportColumn, "renamed_parent");
	assert.equal(child.dynamicFrom.sets.yes.exportColumn, "child");
});

test("blank and duplicate IDs are refused without replacing a question", () => {
	const before = fixture();
	assert.equal(renameQuestion(before, "parent", " ").ok, false);
	assert.equal(renameQuestion(before, "parent", "child").ok, false);
	assert.equal(renameQuestion(before, "parent", " parent ").ok, true);
	assert.equal(renameQuestion(before, "missing", "different").ok, false);
});

test("new version columns use question IDs for ordinary and dependent option sets", () => {
	const before = fixture();
	const next = questionIdColumns(before);
	assert.equal(next.questions[0].exportColumn, "parent");
	assert.equal(next.questions[1].exportColumn, "child");
	assert.equal(next.questions[1].dynamicFrom.sets.yes.exportColumn, "child");
	assert.equal(before.questions[1].dynamicFrom.sets.yes.exportColumn, "old_yes");
	assert.deepEqual(questionIdColumns(next), next);
});

const provenance = {
	variableId: "10000000-0000-4000-8000-000000000001",
	level: "universal",
	code: "Play1",
	copiedRevision: 3,
	copiedAt: "2026-12-12T15:00:00.000Z",
	edited: false
};
const tagged = () =>
	questionIdColumns({
		...fixture(),
		questions: fixture().questions.map(q => ({ ...q, librarySource: { ...provenance } }))
	});

test("ordinary question edits set a sticky provenance marker but no-op edits do not", () => {
	const raw = tagged();
	const parent = raw.questions[0];
	const unchanged = updateQuestion(raw, "parent", {
		label: parent.label,
		options: structuredClone(parent.options),
		hint: undefined
	});
	assert.equal(unchanged.questions[0].librarySource.edited, false);
	const reordered = updateQuestion(raw, "parent", {
		options: parent.options.map(({ code, label }) => ({ label, code }))
	});
	assert.equal(reordered.questions[0].librarySource.edited, false);
	for (const patch of [
		{ label: "New" },
		{ options: [{ code: "yes", label: "Indeed" }] },
		{ required: true },
		{ dependsOn: { kind: "answered", question: "independent" } },
		{ hint: "Guide" }
	]) {
		const next = updateQuestion(raw, "parent", patch);
		assert.deepEqual(next.questions[0].librarySource, { ...provenance, edited: true });
		assert.equal(next.questions[1].librarySource.edited, false);
	}
	const changed = updateQuestion(raw, "parent", { label: "New" });
	const reverted = updateQuestion(changed, "parent", { label: parent.label });
	assert.equal(reverted.questions[0].librarySource.edited, true);
	assert.equal(parent.librarySource.edited, false);
	const cleared = updateQuestion(updateQuestion(raw, "parent", { hint: "Guide" }), "parent", { hint: undefined });
	assert.equal(cleared.questions[0].librarySource.edited, true);
	assert.equal("hint" in cleared.questions[0], false);
	assert.equal(updateQuestion(fixture(), "parent", { label: "New" }).questions[0].librarySource, undefined);
});

test("renaming tags the changed parent and dependent references, but not unrelated copies or moves", () => {
	const raw = tagged();
	assert.equal(renameQuestion(raw, "parent", " parent ").raw.questions[0].librarySource.edited, false);
	const renamed = renameQuestion(raw, "parent", "renamed");
	assert.equal(renamed.ok, true);
	assert.deepEqual(
		renamed.raw.questions.map(q => q.librarySource.edited),
		[true, true, false]
	);
	assert.equal(renamed.raw.questions[0].librarySource.code, "Play1");
	assert.deepEqual(
		moveQuestion(raw, "independent", 0).raw.questions.map(q => q.librarySource.edited),
		[false, false, false]
	);
	assert.deepEqual(
		questionIdColumns(raw).questions.map(q => q.librarySource.edited),
		[false, false, false]
	);
});

test("source tags survive JSON persistence and the canonical form parser after edits", () => {
	const edited = updateQuestion(tagged(), "parent", { label: "New" });
	const reloaded = formDefinitionSchema.parse(JSON.parse(JSON.stringify(edited)));
	assert.deepEqual(reloaded.questions[0].librarySource, { ...provenance, edited: true });
	assert.deepEqual(reloaded.questions[1].librarySource, provenance);
});

test("saving to the library replaces a question's tag outright, which an ordinary edit never does", () => {
	const raw = updateQuestion(tagged(), "parent", { label: "New" });
	assert.equal(raw.questions[0].librarySource.edited, true);
	const before = structuredClone(raw);
	const saved = {
		variableId: "20000000-0000-4000-8000-000000000002",
		level: "project",
		code: "Parent1",
		copiedRevision: 1,
		copiedAt: "2026-12-19T09:30:00.000Z",
		edited: false
	};
	const next = tagQuestion(raw, "parent", saved);
	assert.deepEqual(next.questions[0].librarySource, saved);
	// The rest of the question, and every other question, stay exactly as they were.
	assert.deepEqual(
		{ ...next.questions[0], librarySource: undefined },
		{ ...raw.questions[0], librarySource: undefined }
	);
	assert.deepEqual(next.questions.slice(1), raw.questions.slice(1));
	assert.deepEqual(raw, before);
	// An ordinary edit with the same tag keeps the old one and marks it edited instead.
	const edited = updateQuestion(raw, "parent", { librarySource: saved });
	assert.deepEqual(edited.questions[0].librarySource, raw.questions[0].librarySource);

	// An untagged question takes the tag, the result passes the form's own parser, and an unknown ID changes nothing.
	const plain = tagQuestion(fixture(), "child", saved);
	assert.deepEqual(plain.questions[1].librarySource, saved);
	assert.equal(plain.questions[0].librarySource, undefined);
	assert.deepEqual(formDefinitionSchema.parse(JSON.parse(JSON.stringify(plain))).questions[1].librarySource, saved);
	assert.deepEqual(tagQuestion(fixture(), "missing", saved), fixture());
});
