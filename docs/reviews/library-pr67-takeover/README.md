# Library and schema-3 recovery, December 5, 2026

## Recovered source

The cloud work is recovered from `origin/work` at `0f8988a9c24841ef5ece0cc9c4d0f0ed14605ad3`, based on `c69873c`. It includes CON-09, DB-22, MOB-53 and BE-28: the schema-3 contract, offline preflight and migration, API source-tag lifecycle, paired form engines, collector cache preservation, generated types and rollout documentation.

The frontend is recovered from `origin/master` at `2cd9b7736f3262c385aea42bf79ac5ac17a3bce2`: [PR 67](https://github.com/Audit-Tools-DECA-Lab-Cornell/deca-mark/pull/67) merged as `eb7bfcc`, followed by [PR 68](https://github.com/Audit-Tools-DECA-Lab-Cornell/deca-mark/pull/68). Both library review findings and the save-acknowledgement browser checks are already fixed there. This continuation retains those merged implementations instead of the earlier local alternatives.

The combined source is restored as working-tree changes. Local HEAD remains `c69873c`; no branch, commit, merge commit, push, deployment or hosted migration was made. The existing edits to `backend/src/fieldmaps_api/form_schemas.py`, `backend/src/fieldmaps_api/routers/form_templates.py`, `backend/src/fieldmaps_api/services/form_sets.py`, `backend/tests/test_form_sets.py` and `supabase/migrations/20261125204859_project_activity_mapping_sets.sql` are preserved.

## Integration changes

- Resolved duplicate WEB-62/WEB-73 and OPS-21 plan additions, retaining merged frontend acceptance and recovered hosted database evidence. OPS-22 remains the separate hosted copy/save/publish check. Updated the feature brief and component documentation to distinguish source recovery from release.
- Retained the merged exact-name group matching with distinct numbered URL slugs, and the removal refusal that prevents a copied question from changing a form's round.
- Updated the library-picker, form-feedback and action-failure browser fixtures to use `FORM_SCHEMA_VERSION` instead of submitting schema 2 to the recovered schema-3 API.
- Updated the legacy-fields refusal test to use the current schema constant, so it tests the invalid definition rather than failing earlier on an obsolete version.

The standalone picker still copies free-text provenance. Tagged picking and dependency closure remain WEB-64/WEB-65; the source-tag API support does not complete those UI tasks.

## Verification before local cutover

Node 24.18.0 and pnpm 10.17.1 were used.

| Check | Result |
| --- | --- |
| Web unit suite | 640 passed |
| Mobile suite | 1,326 passed; 6 skipped by the suite |
| Web TypeScript and ESLint | Passed after the fixture updates |
| Mobile TypeScript and Biome | Passed; Biome reported informational findings only |
| Backend database-free suite, isolated source | 822 passed; 434 integration tests deselected |
| Focused API/form/migration suite, disposable database | 254 passed |
| Full SQL baseline, assertions and concurrency rehearsal | Passed on disposable PostgreSQL 17/PostGIS |
| Backend Ruff and BasedPyright, isolated source | Passed; 0 type errors/warnings |
| Form-engine parity | Passed |
| Form schema, OpenAPI and both client type generators | Two successive runs matched the recovered artifacts exactly |
| Plan and whitespace checks | Passed; 230 plan tasks |

The API selection covered form authoring/normalization, shared definition cases, scoped library reads and usage, noncanonical refusal, observation interpretation, published-form compatibility, Reliability, version boundaries and migration rehearsals. The migration tests verified unchanged definition bytes, revisions, observations and bindings, stale-proof and reserved-key refusal, and restored publication guards. No persistent database was advanced to schema 3.

Backend isolation was necessary because the pre-existing activity-mapping-set work has three Ruff S608 findings, two parameter-dictionary type errors, and ungenerated OpenAPI routes. The isolated source at `/tmp/deca-schema3-verify` excludes those five unrelated edits and uses the unchanged base versions of the two tracked files. It does not alter them in the working tree. At that checkpoint the working tree still had outstanding `pnpm check` failures. The initial root-level Python invocation also used the wrong working directory for container/configuration fixtures; the reported 822-test rerun used `backend/`.

The first focused API invocations collected no tests because of incorrect file names; the reported 254-test run used the actual changed test paths. The initial `uv` wrapper could not access its home cache in the sandbox; the installed virtualenv tools completed the isolated backend checks.

Logs from this continuation are `/tmp/deca-recovery-web-unit.log`, `/tmp/deca-recovery-mobile.log`, `/tmp/deca-recovery-web-check-final.log`, `/tmp/deca-recovery-python-clean.log`, `/tmp/deca-recovery-api.log` and `/tmp/deca-recovery-sql.log`.

## Browser and release boundaries

Before schema-3 recovery, the original schema-2 frontend passed all 36 product cases across the desktop/phone library and picker runs and focused reruns. The initial combined run had 42 passes (including authentication setup) and two failures: an extra manual browser visit disturbed request counting, and a reload raced the save acknowledgement. The focused rerun after the acknowledgement wait passed at both widths. The merged PR subsequently supplied its own equivalent acknowledgement fix and additional round-removal coverage.

Those earlier results do not establish browser acceptance of the combined schema-3 source. The schema-2 run preceded the schema-3 browser verification recorded below. Physical-device cutover remains pending.

The recovered [December 3 hosted record](../library-seed-and-read/hosted-2026-12-03.md) is evidence supplied by the cloud branch, not a new hosted verification. OPS-21/OPS-22 remain open. Follow the [schema-3 cutover guide](../../../database/hosted/form-schema3-rollout.md) before activating matching storage, API, web and collector versions. Hosted migration/deployment and any data repair require their own authorization. The 97 held workbook rows and reference-template approval remain outside this recovery.


## Local schema-3 cutover

The activity-mapping-set queries now use static SQL and typed parameters. OpenAPI and both client type files include the existing form-set routes. Regeneration matched the updated artifacts byte for byte. The full workspace `pnpm check`, 823 database-free backend tests, and both disposable form-set tests passed. The form-set integration test verifies saving, exact retry, listing, and loading the preserved definition at schema 3.

On the local Supabase database `supabase_db_field-maps`, all 58 form versions and two templates passed preflight. A private backup of both affected tables was captured before applying `20261204015429_form_schema3`. The ledger source matched the reviewed migration, both form tables now store schema 3, and the published-form immutability trigger is enabled. Before-and-after fingerprints matched for the form and template rows excluding the schema version, all 535 observations, and all 221 site packages. The restarted local API returned HTTP 200 from `/ready` and served the schema-3 API contract.

The persistent database cutover applied only the schema-3 migration. The separate activity-mapping-set migration was exercised on disposable PostgreSQL. Hosted activation and physical-device acceptance remain separate.

Playwright passed 72 checks in 3.1 minutes, including eight sign-ins and 64 product checks at 1440 px and 390 px. The run covered scoped browsing, filters and reload, accessibility scans, copy and collision refusal, draft save and publish, and recovery from stale edits and lost replies. Two observation pagination cases were skipped because they require the separate zone review fixture. The report is in `database/.local/e2e/playwright-report`.
