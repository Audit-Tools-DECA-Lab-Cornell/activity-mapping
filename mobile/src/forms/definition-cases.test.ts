import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildObservation, type ObservationInput } from "../domain/build-observation";
import { packageBindingSchema } from "../domain/package-binding";
import { serializeBoundObservation, wireBodySchema } from "../sync/wire-body";
import {
  FORM_SCHEMA_VERSION,
  isUnknownSchemaVersion,
  parseFormDefinition,
  parseServedDefinition,
} from "./definition";
import { exportAnswers, pruneAnswers, reviewProblems, visibleQuestions } from "./engine";

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

const suite = z
  .object({
    currentSchemaVersion: z.number(),
    definition: z.record(z.string(), z.unknown()),
    question: z.record(z.string(), z.unknown()),
    cases: z.array(
      z.object({
        id: z.string(),
        patch: z.record(z.string(), z.unknown()),
        definitionPatch: z.record(z.string(), z.unknown()).optional(),
        valid: z.boolean(),
        // A schema version is served beside the definition, never inside it.
        schemaVersion: z.unknown().optional(),
        refusal: z.literal("unknown_schema_version").optional(),
      }),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../contracts/forms/definition.cases.json", import.meta.url),
        "utf8",
      ),
    ),
  );

describe("shared canonical definition cases", () => {
  for (const scenario of suite.cases) {
    it(scenario.id, () => {
      // Given the same authored input as Python.
      const question = { ...suite.question, ...scenario.patch };
      const input = {
        ...suite.definition,
        ...scenario.definitionPatch,
        questions: [question],
      };
      const served = "schemaVersion" in scenario;
      const read = () =>
        served ? parseServedDefinition(scenario.schemaVersion, input) : parseFormDefinition(input);
      if (!scenario.valid) {
        if (served) {
          const refusal = thrown(read);
          expect(isUnknownSchemaVersion(refusal)).toBe(true);
          expect(refusal).toMatchObject({ code: scenario.refusal });
        } else expect(read).toThrow();
        return;
      }
      const { librarySource, source } = question;
      const { questions } = read();
      expect(questions).toHaveLength(1);
      expect(questions[0]?.librarySource).toEqual(librarySource);
      expect(questions[0]?.source).toBe(source);
    });
  }

  it("reads the schema version the contract names as current", () => {
    expect(FORM_SCHEMA_VERSION).toBe(suite.currentSchemaVersion);
  });

  it("refuses a definition served with no schema version", () => {
    const input = { ...suite.definition, questions: [suite.question] };
    expect(isUnknownSchemaVersion(thrown(() => parseServedDefinition(undefined, input)))).toBe(
      true,
    );
  });

  for (const bound of ["min", "max"]) {
    for (const value of [Infinity, -Infinity, NaN]) {
      it(`rejects ${bound}=${value}`, () => {
        const input = {
          ...suite.definition,
          questions: [{ ...suite.question, [bound]: value }],
        };
        expect(() => parseFormDefinition(input)).toThrow();
      });
    }
  }
});

describe("bounded canonical collection", () => {
  for (const { id, answer } of [
    { id: "equal-positive-bounds", answer: 10 },
    { id: "ordered-negative-bounds", answer: -3 },
    { id: "equal-zero-bounds", answer: 0 },
    { id: "answer-id-round_type", answer: 3 },
  ]) {
    it(`collects and serializes ${id} through the production builder`, () => {
      const scenario = suite.cases.find((candidate) => candidate.id === id);
      if (!scenario) throw new Error(`Missing authored case ${id}`);
      const form = parseFormDefinition({
        ...suite.definition,
        status: "published",
        questions: [{ ...suite.question, min: 0, max: 10, ...scenario.patch }],
      });
      const question = form.questions[0];
      if (!question || question.max === undefined) throw new Error("Bounded question required");
      const binding = packageBindingSchema.parse({
        issuer: "https://synthetic.invalid/auth/v1",
        projectId: "10000000-0000-4000-8000-000000000002",
        siteId: "10000000-0000-4000-8000-000000000003",
        packageId: "10000000-0000-4000-8000-000000000004",
        packageVersion: 1,
        packageSha256: "a".repeat(64),
        zoneId: "10000000-0000-4000-8000-000000000005",
        zoneCode: "A",
        zoneLabel: "Synthetic zone",
      });
      const input: ObservationInput = {
        id: "10000000-0000-4000-8000-000000000006",
        form,
        answers: { [question.id]: answer },
        binding,
        projectId: binding.projectId,
        siteId: binding.siteId,
        observer: "QA",
        coordinates: [-76.4857, 42.4482],
        createdAt: "2026-10-17T12:00:00.000Z",
        startedAt: "2026-10-17T11:59:00.000Z",
        context: {
          packageId: binding.packageId,
          packageVersion: "v1",
          zoneId: binding.zoneCode,
          zoneLabel: binding.zoneLabel,
          roundType: "standard",
          freshPeriod: true,
          inheritedFrom: "",
        },
        placement: { source: "hand", gpsAccuracyMetres: null },
      };
      const result = buildObservation(input);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.message);
      const wire = wireBodySchema.parse(JSON.parse(serializeBoundObservation(result.record)));
      expect(wire.round_type).toBe("standard");
      expect(wire.answers).toEqual({ [question.id]: answer });
      expect(buildObservation({ ...input, answers: { [question.id]: question.max + 1 } }).ok).toBe(
        false,
      );
    });
  }
});

it("collects and exports a tagged choice exactly as the standalone question", () => {
  const choice = (id: string) => {
    const scenario = suite.cases.find((candidate) => candidate.id === id);
    if (!scenario) throw new Error(`Missing authored case ${id}`);
    return parseServedDefinition(scenario.schemaVersion, {
      ...suite.definition,
      status: "published",
      questions: [{ ...suite.question, ...scenario.patch }],
    });
  };
  const standalone = choice("standalone-question-with-workbook-source");
  const tagged = choice("library-source-universal");
  const binding = packageBindingSchema.parse({
    issuer: "https://synthetic.invalid/auth/v1",
    projectId: "10000000-0000-4000-8000-000000000002",
    siteId: "10000000-0000-4000-8000-000000000003",
    packageId: "10000000-0000-4000-8000-000000000004",
    packageVersion: 1,
    packageSha256: "a".repeat(64),
    zoneId: "10000000-0000-4000-8000-000000000005",
    zoneCode: "A",
    zoneLabel: "Synthetic zone",
  });
  const answers = { Child_AgeRange: "child" };
  const input: ObservationInput = {
    id: "10000000-0000-4000-8000-000000000006",
    form: standalone,
    answers,
    binding,
    projectId: binding.projectId,
    siteId: binding.siteId,
    observer: "QA",
    coordinates: [-76.4857, 42.4482],
    createdAt: "2026-10-17T12:00:00.000Z",
    startedAt: "2026-10-17T11:59:00.000Z",
    context: {
      packageId: binding.packageId,
      packageVersion: "v1",
      zoneId: binding.zoneCode,
      zoneLabel: binding.zoneLabel,
      roundType: "standard",
      freshPeriod: true,
      inheritedFrom: "",
    },
    placement: { source: "hand", gpsAccuracyMetres: null },
  };
  for (const candidate of [answers, {}, { Child_AgeRange: "unknown" }]) {
    expect(visibleQuestions(tagged, candidate).map((question) => question.id)).toEqual(
      visibleQuestions(standalone, candidate).map((question) => question.id),
    );
    const problems = (form: typeof tagged) =>
      reviewProblems(form, candidate).map(({ question, reason }) => [question.id, reason]);
    expect(problems(tagged)).toEqual(problems(standalone));
    const pruned = pruneAnswers(tagged, candidate);
    const original = pruneAnswers(standalone, candidate);
    expect(pruned.answers).toEqual(original.answers);
    expect(pruned.dropped.map((question) => question.id)).toEqual(
      original.dropped.map((question) => question.id),
    );
  }
  expect(exportAnswers(tagged, answers)).toEqual(exportAnswers(standalone, answers));
  const before = buildObservation(input);
  const after = buildObservation({ ...input, form: tagged });
  expect(after).toEqual(before);
  if (!before.ok || !after.ok) throw new Error("The authored choice could not be collected");
  const body = serializeBoundObservation(after.record);
  expect(body).toBe(serializeBoundObservation(before.record));
  expect(wireBodySchema.parse(JSON.parse(body)).answers).toEqual(answers);
});
