import { strToU8 } from "fflate";
import { expect, it } from "vitest";
import { pruneAnswers } from "../../forms/engine";
import { readDraft, saveDraft } from "../../storage/draft-store";
import { saveObservation } from "../../storage/observation-store";
import { installPackage, readCatalog } from "../../storage/package-catalog";
import { boundDraft, boundRecord } from "../../storage/package-store.fixture";
import { pendingObservations } from "../../storage/sync-store";
import { serializeBoundObservation } from "../../sync/wire-body";
import { boundFixture, ids } from "./bound-fixture.test-helper";
import { packageIdentity, readInstalledPackage } from "./installation";
import { harness, hash, issuer, owner } from "./lifecycle.test-helper";
import { preparePackage, storedForms } from "./prepare";

it.each([
  { version: 2, storedExtension: false, status: "verified" },
  { version: 2, storedExtension: true, status: "update_required" },
  { version: 99, storedExtension: false, status: "update_required" },
])("preserves unfinished work with an installed schema $version form ($status)", async ({
  version,
  storedExtension,
  status,
}) => {
  const h = await harness();
  try {
    const f = boundFixture();
    const stored = await preparePackage(ids.project, f.site, f.source);
    const retained = JSON.stringify({
      ...stored,
      formSchemaVersions: { play: version, inventory: null },
      forms: {
        ...stored.forms,
        play: storedExtension
          ? { ...stored.forms.play, unknown: { librarySource: null } }
          : stored.forms.play,
      },
    });
    const identity = packageIdentity(issuer, stored);
    const entry = {
      identity,
      contentPath: "retained/package.json",
      metadata: {
        contentSha256: await hash(strToU8(retained)),
        savedAt: stored.savedAt,
        archiveBytes: stored.archiveBytes,
      },
    };
    h.files.stage(entry.contentPath, retained);
    await installPackage(h.database, owner, entry);
    const zone = stored.manifest.zones[0];
    if (!zone) throw new Error("The retained package has no zone");
    const binding = {
      ...identity,
      zoneId: zone.zone_id,
      zoneCode: zone.zone_code,
      zoneLabel: zone.label,
    };
    const context = {
      ...boundRecord.context,
      packageId: binding.packageId,
      packageVersion: `v${binding.packageVersion}`,
      zoneId: binding.zoneCode,
      zoneLabel: binding.zoneLabel,
    };
    const formVersion = stored.manifest.forms.play.form_version;
    const draft = {
      ...boundDraft,
      id: "60000000-0000-4000-8000-000000000002",
      schemaVersion: 2 as const,
      owner,
      context,
      binding,
      formVersion,
      siteId: identity.siteId,
      packageId: identity.packageId,
      answers: { age_range: "age_3_5" },
    };
    const record = {
      ...boundRecord,
      context,
      binding,
      formVersion,
      projectId: identity.projectId,
      siteId: identity.siteId,
    };
    await saveDraft(h.database, owner, draft);
    await saveObservation(h.database, record, owner);
    const draftRows = h.sqlite.prepare("SELECT * FROM observation_drafts").all();
    const recordRows = h.sqlite.prepare("SELECT * FROM observations").all();
    const opening = readInstalledPackage(h.database, owner, identity, h.files, hash);
    if (status === "verified") {
      const reopened = await opening;
      if (!reopened) throw new Error("The legacy package did not reopen");
      const form = storedForms(reopened).play;
      expect(form).toEqual(storedForms(stored).play);
      expect(pruneAnswers(form, draft.answers).answers).toEqual(draft.answers);
    } else {
      await expect(opening).rejects.toMatchObject({ code: "unknown_schema_version" });
    }
    expect(await h.operations.catalog()).toMatchObject([{ status, identity }]);
    expect(await readCatalog(h.database, owner, identity)).toEqual(entry);
    expect(h.files.read(entry.contentPath)).toBe(retained);
    expect(h.sqlite.prepare("SELECT * FROM observation_drafts").all()).toEqual(draftRows);
    expect(h.sqlite.prepare("SELECT * FROM observations").all()).toEqual(recordRows);
    expect(await readDraft(h.database, owner)).toEqual(draft);
    expect(await pendingObservations(h.database, owner, Date.now())).toMatchObject([
      { body: serializeBoundObservation(record) },
    ]);
  } finally {
    h.close();
  }
});
