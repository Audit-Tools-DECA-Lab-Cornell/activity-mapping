import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { load } from "./support.mjs";

const forms = new URL("../../../contracts/forms/", import.meta.url);
const cases = new URL("cases/", forms);
const read = (name, directory) => JSON.parse(readFileSync(new URL(name, directory), "utf8"));
const { parseFormDefinition } = await load("lib/forms/definition.ts");
const { pruneAnswers, reviewProblems, visibleQuestions } = await load("lib/forms/engine.ts");

for (const name of readdirSync(cases)
	.filter(file => file.endsWith(".cases.json"))
	.sort()) {
	const suite = read(name, cases);
	const canonical = read(`${suite.formVersion}.json`, forms);
	for (const scenario of suite.cases) {
		test(`${suite.formVersion}: ${scenario.id}`, () => {
			const form = parseFormDefinition(
				scenario.definition === undefined ? canonical : suite.definitions[scenario.definition]
			);
			for (const { answers, expected } of scenario.steps) {
				const visible = visibleQuestions(form, answers);
				const problems = reviewProblems(form, answers);
				const pruned = pruneAnswers(form, answers);
				assert.deepEqual(
					visible.map(({ id }) => id),
					expected.visible
				);
				assert.deepEqual(
					problems.map(({ question, reason }) => ({ id: question.id, reason })),
					expected.problems
				);
				assert.deepEqual(pruned.answers, expected.answers);
				assert.deepEqual(
					pruned.dropped.map(({ id }) => id),
					expected.dropped
				);
				for (const [id, codes] of Object.entries(expected.options ?? {})) {
					assert.deepEqual(
						visible.find(question => question.id === id)?.options.map(option => option.code),
						codes
					);
				}
				for (const [id, label] of Object.entries(expected.labels ?? {})) {
					assert.equal(visible.find(question => question.id === id)?.label, label);
				}
			}
		});
	}
}
