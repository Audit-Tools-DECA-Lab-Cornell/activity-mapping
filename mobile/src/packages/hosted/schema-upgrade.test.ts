import { describe, expect, it } from "vitest";
import cases from "../../../../contracts/forms/definition.cases.json";
import playDefinition from "../../../../contracts/forms/janet-test-v1.json";
import { formForRound } from "../../session/round-forms";
import { boundFixture, ids } from "./bound-fixture.test-helper";
import { cachedForm } from "./form-upgrade";
import { installVerifiedPackage, packageIdentity, readInstalledPackage } from "./installation";
import { harness, hash, issuer, owner } from "./lifecycle.test-helper";
import { preparePackage, storedForms } from "./prepare";
import { historicalForm } from "./verify-bound";

const example = cases.cases.find((scenario) => scenario.id === "library-source-universal");
const tag = example?.patch.librarySource;
if (!tag || typeof tag !== "object" || Array.isArray(tag))
  throw new Error("The shared library source case is missing");

describe("Retained package schema transition", () => {
  it("converts only known canonical legacy JSON without changing its raw bytes", () => {
    const before = JSON.stringify(playDefinition);
    expect(cachedForm(undefined, playDefinition).version).toBe(playDefinition.version);
    expect(cachedForm(1, playDefinition).version).toBe(playDefinition.version);
    expect(cachedForm(2, playDefinition)).toEqual(cachedForm(3, playDefinition));
    expect(JSON.stringify(playDefinition)).toBe(before);
    expect(() => cachedForm(undefined, { ...playDefinition, futureSetting: true })).toThrow();
    expect(() =>
      cachedForm(undefined, { ...playDefinition, columnNaming: "questionId" }),
    ).toThrow();
    expect(() => cachedForm(99, playDefinition)).toThrow();
  });
  it("preserves served schema metadata and refuses unknown cache or online versions", async () => {
    const f = boundFixture();
    const stored = await preparePackage(ids.project, f.site, f.source);
    expect(stored.formSchemaVersions).toEqual({ play: 3, inventory: null });
    expect(storedForms(stored).play.version).toBe(stored.manifest.forms.play.form_version);
    expect(() =>
      storedForms({ ...stored, formSchemaVersions: { play: 99, inventory: null } }),
    ).toThrow();
    await expect(
      preparePackage(ids.project, f.site, {
        ...f.source,
        formVersion: async (code) => ({
          ...(await f.source.formVersion(code)),
          schema_version: 99,
        }),
      }),
    ).rejects.toThrow();
  });
  it("does not activate a previously ignored observer role during a legacy upgrade", () => {
    const definition = {
      ...playDefinition,
      questions: playDefinition.questions.map((question) => ({
        ...question,
        ...(question.id === "observer_initials" ? { role: "observer" } : {}),
      })),
    };
    for (const version of [undefined, 1]) expect(() => cachedForm(version, definition)).toThrow();
    expect(
      cachedForm(2, definition).questions.find((question) => question.id === "observer_initials")
        ?.role,
    ).toBe("observer");
  });

  it.each([
    { ...playDefinition, questions: [{ ...playDefinition.questions[0], librarySource: tag }] },
    { ...playDefinition, questions: [{ ...playDefinition.questions[0], librarySource: null }] },
    { ...playDefinition, unknown: { nested: [{ librarySource: tag }] } },
  ])("refuses to interpret source data previously ignored by a cached form", (definition) => {
    for (const version of [undefined, 1, 2]) {
      expect(() => cachedForm(version, definition)).toThrow(
        expect.objectContaining({ code: "unknown_schema_version" }),
      );
    }
  });

  it("verifies the bound legacy form version before interpreting its definition", async () => {
    const f = boundFixture();
    const stored = await preparePackage(ids.project, f.site, f.source);
    expect(() =>
      storedForms({
        ...stored,
        formSchemaVersions: { play: 2, inventory: null },
        forms: {
          ...stored.forms,
          play: { ...stored.forms.play, version: "wrong-version" },
        },
      }),
    ).toThrow("The bound form definition is not a published snapshot.");
  });

  it("refuses contradictory inventory schema metadata and reads an old cache without metadata", async () => {
    const f = boundFixture();
    const stored = await preparePackage(ids.project, f.site, f.source);
    const refusal = expect.objectContaining({ code: "unknown_schema_version" });
    expect(() => storedForms({ ...stored, formSchemaVersions: { play: 3, inventory: 3 } })).toThrow(
      refusal,
    );

    const inventory = { form_version: "inventory-v1", form_version_id: ids.form };
    const withInventory = {
      ...stored,
      manifest: { ...stored.manifest, forms: { ...stored.manifest.forms, inventory } },
      forms: {
        ...stored.forms,
        inventory: { ...stored.forms.play, version: inventory.form_version },
      },
    };
    expect(() => storedForms(withInventory)).toThrow(refusal);
    const { formSchemaVersions: _versions, ...legacy } = withInventory;
    expect(storedForms(legacy).inventory?.version).toBe(inventory.form_version);
  });

  it("refuses a malformed source tag on a served schema 3 form", async () => {
    const f = boundFixture();
    const binding = f.site.package.forms.play;
    const served = await f.source.formVersion(binding.form_version);
    expect(() =>
      historicalForm(
        {
          ...served,
          definition: {
            ...served.definition,
            questions: [{ ...playDefinition.questions[0], librarySource: { ...tag, edited: 0 } }],
          },
        },
        binding,
      ),
    ).toThrow("The site's form could not be read.");
  });

  it("retains a served source tag through installation and opens the same play form for both rounds", async () => {
    const h = await harness();
    try {
      const f = boundFixture();
      const stored = await preparePackage(ids.project, f.site, {
        ...f.source,
        formVersion: async (code) => {
          const served = await f.source.formVersion(code);
          return {
            ...served,
            definition: {
              ...served.definition,
              questions: playDefinition.questions.map((question, index) =>
                index === 0 ? { ...question, librarySource: tag } : question,
              ),
            },
          };
        },
      });
      await installVerifiedPackage(
        h.database,
        owner,
        issuer,
        stored,
        h.files,
        hash,
        "tagged",
        () => true,
      );
      const identity = packageIdentity(issuer, stored);
      const reopened = await readInstalledPackage(h.database, owner, identity, h.files, hash);
      expect(reopened?.formSchemaVersions).toEqual({ play: 3, inventory: null });
      if (!reopened) throw new Error("The tagged package did not reopen");
      const forms = storedForms(reopened);
      expect(forms.play.questions[0]?.librarySource).toEqual(tag);
      expect(formForRound({ forms }, "standard")).toBe(forms.play);
      expect(formForRound({ forms }, "reliability")).toBe(forms.play);
    } finally {
      h.close();
    }
  });
});
