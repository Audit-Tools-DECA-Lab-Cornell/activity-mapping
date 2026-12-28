# Activity Mapper API plan (`backend/`)

Reconciled 2026-10-15: [current roadmap](../docs/plan/current-state.md). BE-22 is the authoritative current zone API implementation. BE-17’s bounded-array handoff and BE-18 to BE-20’s `/v2`/feature-flag evidence are historical; their active contract has been superseded. Broader BE-13 Storage, BE-14 viewport/domain analysis and BE-15 live GIS access work remain separate.

This file is part of the [Activity Mapper production plan](../docs/plan/README.md) and defines the `BE-*` tasks.
- The [historical web flow proposal](WEB-FLOW-PLAN.md) records the 2026-10-08 scope; [the current web handoff](WEB-FLOW-HANDOFF.md) points to BE-22’s replacement contract. Task status remains in the owning plans.
- **Endpoint shapes and the error envelope** are owned by [contracts.md](../docs/plan/contracts.md). Implement them as written there; if one must change, change contracts.md first.
- **Database objects** these tasks rely on are `DB-*` tasks in [supabase/PLAN.md](../supabase/PLAN.md).
- **Layering and module boundaries** are in [architecture.md](../docs/plan/architecture.md#layering-inside-each-component).

## Context (reconciled 2026-10-15)

**Code layout**
- `main.py` assembles the app and includes routers for identity/tenancy, sites, forms, bound collection, zone drafts and observation analysis.
- Routers manage authenticated transactions through `deps.py`; services own use cases and raise domain errors; repositories execute SQL from matching `queries/` modules.
- `errors.py` provides the error envelope, OpenAPI models and exception handler.
- Pure domain modules live under `domain/`: `forms.py`, `packages.py`, `geojson.py` and `qgis_project.py`.

**Routes:** health/readiness, identity, organizations, projects, memberships, invitations, forms, UUID-addressed sites/packages, zone drafts/publication, bound observation upload, historical list/detail, summary and export on the sole `/v1` surface. Stable operation IDs and response schemas are exported without database access.

**Authentication** (`auth.py`)
- Verifies ES256/RS256 against JWKS (`PyJWKClient`, cached 300 s).
- Requires `exp`, `sub`, `iss` and `aud`, with 30 seconds of clock leeway.
- Rejects anonymous tokens and malformed anonymous claims.

**Per-request identity.**
- Every request runs in `user_transaction`, which sets `fieldmaps.user_id` (`deps.py`).
- Since BE-16 (2026-09-26), every role-check query names the caller: `m.user_id = fieldmaps.request_user_id()`.
- Correctness no longer depends on the memberships SELECT policy hiding other members' rows. DB-05 widens that policy for managers.

**Operations**
- Readiness checks the database, required current site/package helper functions and cached signing keys; startup rejects privileged database roles.
- Request IDs, sanitized JSON logging, optional Sentry, request-size limits and per-process user rate limits are implemented.
- SQLSTATE determines database error responses; unknown failures are sanitized 500s.
- Separate runtime/test container stages keep test tooling out of the non-root runtime image.

**Forms.** `domain/forms.py` validates the canonical contract with conditions and dynamic choices. New authoring and fresh synthetic initialization use canonical questions. The fields-only reader, validator and export dispatch are gone (BE-24, D32): every API path reads canonical definitions only and refuses anything else with `422 validation_failed`. No immutable definitions or packages are rewritten. BE-22 owns current exact-bound upload/fingerprint acceptance; dated earlier upload/readback results remain historical evidence.

**Tests.** The suite covers real local Supabase plus pure domain and HTTP boundary behavior. BE-03 preserves the existing upload/package scenarios and adds error-envelope coverage.

## Target layout

```
backend/src/fieldmaps_api/
  main.py                 app factory: config, engine, middleware, exception handlers, include_router
  errors.py               domain errors + one handler → error envelope
  observability.py        JSON logging, request id middleware, Sentry init
  deps.py                 authenticate, user_transaction, rate limiter
  routers/{identity,tenancy,sites,instrument,collection,analysis,gis}.py
  services/{…same…}.py    use cases; raise domain errors
  repositories/{…same…}.py + queries/{…}.py   SQL only
  domain/{forms,packages,geojson,qgis_project}.py   pure logic (moved, unchanged APIs)
```

## Tasks

### BE-17: Complete the backend contract for the live web workspace
Status: done (2026-10-08, local backend acceptance) · Phase 3 · Size L · Depends: BE-07, BE-11 · Blocks: none
Verified locally: 293 API tests, SQL/Auth-hook/hosted-verification-on-local suites, Ruff and BasedPyright pass. All 433 mobile tests, mobile typecheck/lint, form parity, generated contract consistency and plan checks pass. The local browser seed ran twice with eight unique records; live HTTP checks verified role inheritance, tenant denial, CORS and archive checksum. See [handoff and release evidence](WEB-FLOW-HANDOFF.md#verification-2026-10-08). No new migration or hosted change; frontend browser/device acceptance remains separate.
Read first: [web flow completion proposal](WEB-FLOW-PLAN.md); `tests/test_workspace_api.py`; the current observation-read contract in `docs/plan/contracts.md`.
Do:
1. Add historical form, site and round metadata to direct observation reads without changing upload or list contracts.
2. Verify role changes, invitations, package selection and form lifecycle; fix reproducible backend failures, including browser-readable errors and draft mutation races.
3. Provide a local-only, repeatable browser acceptance seed and a frontend contract handoff documenting bounded reports/exports.
4. Run API, SQL, contract and mobile compatibility checks; record local evidence separately from frontend and hosted acceptance.
Done when: backend acceptance and isolation checks pass, generated contracts are consistent, and the documented local seed succeeds twice without duplicating observations. Frontend browser acceptance and hosted deployment remain separate handoff steps. Full-data analysis remains BE-14; Storage remains BE-13.
Verify: `pnpm backend:check`; `pnpm backend:test`; `pnpm db:test`; `node --test database/seed-web-workspace.test.mjs`; `pnpm contracts:generate`; `pnpm mobile:test`; `pnpm mobile:check`; `pnpm plan:check`.

### BE-01: Harden the container image
Status: done (2026-10-04) · Phase 0 · Size S · Depends: none · Blocks: OPS-04
Verified locally on 2026-10-04: runtime/test images build and all 214 API tests pass inside the test image. Runtime defaults to UID 10001 and contains neither pytest nor tests. The health check passed on PORT 8181 using a non-root host UID for the local password mount; deployment mounts must be readable by UID 10001.
Read first: `backend/Dockerfile`; `database/Makefile` (targets `api-build` and `api-test`); recent commits "Carry the build metadata into the image the tests run in".
Do:
1. Split the Dockerfile into a multi-stage build:
   - a `test` target, which keeps dev dependencies and `tests/` and is used by `make api-test`;
   - a `runtime` target, built with `uv sync --frozen --no-dev --no-install-project`, without tests, running as a non-root `USER`.
2. Start uvicorn with `--proxy-headers --forwarded-allow-ips='*'`, because Render sits behind a proxy. Keep `PORT` handling.
3. Add a `HEALTHCHECK` that calls `/health`.

Done when:
- `make -C database api-build api-test` still passes;
- the runtime image has no pytest and runs as non-root.

Verify: `docker run --rm <runtime-image> id -u` prints something other than 0; `docker run --rm <runtime-image> python -c "import pytest"` fails.

### BE-02: Readiness, observability, and a safe database-error mapping
Status: done (2026-10-04) · Phase 0 · Size M · Depends: none · Blocks: OPS-04
Verified locally on 2026-10-04: readiness/startup guards, sanitized logging/request IDs and SQLSTATE responses pass, including real deadlock and terminated-connection scenarios. Full API suite: 214 passed.
Do:
1. Add `GET /ready`. It runs `SELECT 1` through the pool and fetches the JWKS (cached), and returns 503 with the error envelope if either fails.
2. At startup, query `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user` and refuse to start if either is true (architecture rule 4). Add a test.
3. Add JSON structured logging and an `X-Request-Id` middleware that accepts or generates the id and echoes it. Never log bodies, tokens or `answers`.
4. Initialize Sentry only when `SENTRY_DSN` is set, with scrubbing that matches OPS-07. The DSN can arrive later; the code must work without it.
5. Map database errors by what they are, never by class alone.
   - `DBAPIError` is the base class of every SQLAlchemy driver error. Under asyncpg it also wraps plpgsql `RAISE EXCEPTION` and RLS violations. Catching it wholesale would turn `sole_owner` into a retryable 503.
   - Read `error.orig.sqlstate` and map it as follows:

     | SQLSTATE | Result |
     |---|---|
     | `FM001`–`FM008` | The code and HTTP status in the [contracts.md table](../docs/plan/contracts.md#error-envelope) |
     | `23505` | 409 `conflict` |
     | `23514`, `23502`, class `22` | 422 `validation_failed` |
     | `23503` | 422 `validation_failed` (a reference to something that does not exist) |
     | `42501`, or an RLS `WITH CHECK` violation | 403 `role_required` |
     | Transient: class `08`, `57P01`, `40001`, `40P01`, `55P03`, `57014`, class `53`, SQLAlchemy pool `TimeoutError`, `InterfaceError`, or a connection that was invalidated | 503 `storage_unavailable` |
     | Anything else | 500 `internal`, sent to Sentry |

Done when: the new tests cover all of these:
- `/ready` failing;
- the bypass refusal;
- a request id on responses;
- an `FM002` raised in the database surfacing as 409 `sole_owner`;
- a CHECK violation surfacing as 422;
- a dropped connection and a deadlock surfacing as 503.

Verify: `pnpm backend:test`; `pnpm backend:check`.

### BE-03: Restructure into routers, services and repositories, with the error envelope
Status: done (2026-10-01) · Phase 0 · Size M · Depends: none · Blocks: BE-04, BE-06, BE-07, BE-09, CON-04, GIS-06
Evidence: routers, services, repositories and query modules preserve all eight routes and twelve SQL statements; pure modules moved to `domain/`. Domain and framework exceptions use the documented envelope and OpenAPI model. The local backend suite passed 74 tests before the final malformed-body case; all 12 final error-boundary tests passed separately. Ruff and BasedPyright pass. The subsequent complete suite passed all 131 tests against local Supabase on 2026-10-03, resolving the earlier Docker verification blocker. CORS preflight responses retain their existing middleware behavior.
Read first: every file in `src/fieldmaps_api/`; [contracts.md](../docs/plan/contracts.md#error-envelope).
Do:
1. Move the code into the target layout above. **This is a behaviour-preserving refactor:** the same routes, status codes and bodies, except that errors adopt the envelope.
2. Create `errors.py` with `DomainError(code, message, status, details)` subclasses, and replace every `HTTPException` raised in the repository code.
3. Register one exception handler that turns every error (including FastAPI's 422) into `{error:{code,message,details}}`. Add the envelope as a component schema in the OpenAPI output.
4. Update the mobile (`mobile/src/sync/upload.ts`) and web (`web/src/lib/packages.ts`) error readers only if they parse bodies. Today they branch on status codes, so nothing breaks.

Done when:
- every existing test passes, with assertions updated only for the error body shape;
- no `HTTPException` remains outside `deps.py`.

### BE-04: OpenAPI export without a database
Status: done (2026-10-01) · Phase 0 · Size S · Depends: BE-03 · Blocks: CON-03
Verified: deterministic offline OpenAPI export, unique operation IDs, typed responses and binary archive metadata pass the contract tests.
Do:
1. Add `fieldmaps_api/openapi.py`, which builds the app with a dummy config and no connection, then prints `app.openapi()` as sorted JSON.
2. Add a `make -C backend openapi` target, or a root `Makefile` target, that writes `contracts/openapi.json`.
3. Give every route an `operation_id`, a response model, and the error responses it can return, so the generated client types stay stable.

Done when: running the target twice produces identical output, with no database or network.

### BE-05: Token checks
Status: done (2026-10-01) · Phase 0 · Size S · Depends: none · Blocks: none
Verified: 18 token-policy tests cover expiry boundaries, anonymous claims, and required identity claims.
Read first: `auth.py`; `tests/test_authentication.py`.
Do:
1. Add `leeway=30` to `jwt.decode`.
2. Reject tokens with `is_anonymous: true` (401 `token_invalid`).
3. Keep requiring `sub` as a UUID, and keep checking `iss`, `aud` and `exp`.

Done when: new tests cover leeway on both sides of 30 s and the anonymous-token rejection.

### BE-06: Identity: `GET /v1/me` and `PATCH /v1/me`
Status: done (2026-10-03) · Phase 1 · Size M · Depends: BE-03, DB-05, DB-06, DB-07 · Blocks: BE-07, BE-08, MOB-04, MOB-06, QA-01, WEB-05, WEB-06
Verified: all 18 identity tests pass, including seven real local Supabase scenarios for bootstrap, idempotence, caller isolation and forgotten/missing Auth accounts. The complete backend suite passes 131 tests. Docker launched successfully outside the restricted shell; no installation repair or database reset was needed.
Read first: the identity rows in [contracts.md](../docs/plan/contracts.md#api-endpoint-catalog-v1); DB-06 (`ensure_profile`).
Do:
1. `GET /v1/me` calls `fieldmaps_private.ensure_profile(null)` and returns:
   - the profile;
   - org memberships `[{org id, slug, name, role}]`;
   - project memberships `[{project id, code, name, org id, role, is_training}]`.
   - It is idempotent.
   - `FM005` becomes 403 `account_deleted`. That covers a forgotten profile, and a token whose Auth user is already gone. It is never a 500. Test both cases here.
2. `PATCH /v1/me` accepts a display name (1–100 characters), initials (the observer-code pattern) and a locale.
3. Add the rows to QA-01's isolation suite.

Done when:
- a first call creates the profile and the Training membership;
- a second call changes nothing;
- the tests pass.

### BE-07: Tenancy: organizations, projects, members, invitations
Status: done (2026-10-04) · Phase 1 · Size L · Depends: BE-03, BE-06, DB-05, DB-06 · Blocks: BE-17, MOB-06, QA-01, WEB-06, WEB-07
Verified locally on 2026-10-04: organization/project lifecycle, membership changes, ownership transfer and invitation lifecycle pass. The two-organization, every-role isolation matrix passes; full API suite: 214 passed.
Read first: the tenancy rows in the contracts catalog; DB-05 and DB-06. Every write goes through a DB-06 function. The API holds no INSERT, UPDATE or DELETE on membership or invitation tables.
Do:
1. **Organizations:**
   - `POST /v1/orgs` calls `create_organization`: 409 `conflict` on a slug clash, 403 `limit_reached` over the limit.
   - `GET /v1/orgs`, `GET /v1/orgs/{org}`.
   - `PATCH /v1/orgs/{org}` changes only `name` and `slug`.
2. **Org members.**
   - `GET /v1/orgs/{org}/members`.
   - `PATCH …/members/{user}` calls `set_org_role`; `DELETE` calls `remove_org_member`.
   - `POST /v1/orgs/{org}/transfer-ownership` calls `transfer_ownership`.
   - There is no POST for members: people join only through invitations.
3. **Projects:**
   - `POST /v1/orgs/{org}/projects` calls `create_project`.
   - `GET /v1/orgs/{org}/projects`, `GET /v1/projects/{p}`.
   - `PATCH /v1/projects/{p}` changes only `name`, `description`, `timezone` and `status`.
   - Fold the existing `GET /v1/projects` into this module; its response only gains fields.
4. **Project members.** `GET /v1/projects/{p}/members` (managers), `PATCH …/members/{user}` calls `set_project_role`, and `DELETE` calls `remove_project_member`.
5. **Invitations**, at `POST /v1/projects/{p}/invitations` (project roles) and `POST /v1/orgs/{org}/invitations` (org roles `member` or `admin`).
   - Both take `{role, email?, max_uses, expires_in_days}`.
   - The server generates a token of 32 random bytes (base64url) and/or an 8-character join code (Crockford base32, about 40 bits, no ambiguous characters). It passes only their sha256 hashes to `create_invitation`, and returns the plaintext **once**.
   - A lowercased email binds the invite.
   - `expires_in_days` is converted to an interval for `create_invitation`.
   - `GET` lists invitations without secrets.
   - `DELETE /v1/projects/{p}/invitations/{id}` and `DELETE /v1/orgs/{org}/invitations/{id}` call `revoke_invitation(org, project, id)`, with the scope taken from the URL.
6. **`POST /v1/invitations/preview`** takes `{token}` or `{code}`, consumes nothing, and calls `preview_invitation`.
   - It returns `{organization name, project name, role, expires_at}`, so clients can ask "Join … as …?" before redeeming.
   - It is rate-limited in the same bucket as redemption (BE-09).
7. **`POST /v1/invitations/redeem`** takes `{token}` or `{code}`. It normalises the code (uppercase, dashes stripped), hashes it, and calls `redeem_invitation`.
8. **Invitation email delivery is out of scope.** The web shows a copyable link and code. Emailing links is post-pilot.
9. Add the rows to QA-01.

Done when: every endpoint passes its tests, including the cross-org negatives in QA-01.

### BE-08: Account deletion: `DELETE /v1/me`
Status: done (2026-10-04) · Phase 1 · Size M · Depends: BE-06, DB-06 · Blocks: MOB-07, OPS-11, WEB-06
Verified locally on 2026-10-04: account deletion commits the durable forgotten state before mocked Admin HTTP; sole-owner rollback, pending retries, missing Auth users, credential privacy and bounded HTTP attempts pass against local Supabase. All 22 account-deletion tests pass, including six invalid-key cases proving rejection before database changes or Admin HTTP. The final Docker API suite passes all 242 tests, including the regenerated OpenAPI contract checks. Ruff, BasedPyright and plan checks pass. Hosted Auth deletion and runtime secret provisioning remain unverified.
Needs user: create the Supabase secret key (`sb_secret_…`) and put it in a runtime Secret File (`supabase-secret-key`) for staging and production. It is never committed.
Do:
1. Add a config field `auth_admin_key_file` (optional). When it is missing, the endpoint returns 503 `storage_unavailable` with an explanatory message.
2. **The flow.** It is safe to repeat.
   1. Call `fieldmaps_private.forget_user()` inside the user transaction. `sole_owner` gives 409. `forget_user` is idempotent, so a repeat call for a forgotten profile goes straight to the next step.
   2. After the commit, call the Supabase Admin API `DELETE /auth/v1/admin/users/{id}` with the secret key, with a timeout and one retry. Treat 404 as already deleted. Return 204.
   3. If step 2 still fails, return 202 with `{"status":"pending"}`. Log at ERROR level and send to Sentry, with the user id only.
      - The durable record is the profile's `deleted_at`. It stays set until the Auth deletion cascades the row away (DB-06), and `assert_active_user()` stops that account regaining any membership in the meantime.
      - `DELETE /v1/me` is safe to repeat. The clients retry it a bounded number of times **before** signing out, while their session is still valid (MOB-07, WEB-06). After that, only the server-side record remains.
      - Operators finish leftovers with the query in `docs/Production-Runbook.md` (OPS-09).
3. Map `FM005` from any DB-06 function to 403 `account_deleted`.
4. The secret key is used by this service function only. Test that it never appears in logs.

Done when the tests (with the Admin API mocked) cover:
- success, and sole owner;
- an Admin API failure returns 202, after which `GET /v1/me` returns 403 `account_deleted` and the user has no Training membership;
- a repeated `DELETE /v1/me` with the Admin API healthy returns 204;
- `DELETE /v1/me` for a token whose Auth user is already gone returns 204: `forget_user` is a no-op and the Admin API answers 404, which counts as already deleted.

### BE-09: Rate limits and body-size limits
Status: done (2026-10-04) · Phase 1 · Size S · Depends: BE-03 · Blocks: none
Verified locally on 2026-10-04: ten request-limit tests pass, including chunked oversized bodies, shared preview/redemption throttling, Retry-After, refill and user isolation. Limits remain per-process for the pilot.
Do:
1. Add a body-size middleware:
   - 24 MB for `POST …/packages`, which carries JSON plus a base64 project file (limits in `domain/packages.py`);
   - 4 MB for `POST /v1/sync/upload`. MOB-10 sizes batches to fit, and treats a 413 as "retry with a smaller batch", never as success;
   - 256 KB for everything else.
   - It rejects oversize bodies **before** parsing, with 413 `validation_failed`.
2. Add per-user token-bucket limits, kept in memory (a single instance for the pilot; document that), on:
   - `POST /v1/orgs`: 5 per hour;
   - `POST …/invitations`: 60 per hour;
   - `POST /v1/invitations/redeem` and `POST /v1/invitations/preview`: one shared bucket, 10 per 10 minutes. Preview reveals names for a guessed code, so it must be throttled like redemption;
   - `DELETE /v1/me`: 3 per hour.
   The response is 429 `rate_limited` with `Retry-After`.

Done when: the tests cover 413 and 429, including 429 on preview.

### BE-10: Canonical form validator
Status: done (2026-10-03) · Phase 2 · Size L · Depends: CON-02 · Blocks: BE-11, BE-12, BE-14
Verified: shared cases pass in Python and mobile, including Unicode whitespace parity. All 131 backend tests pass against local Supabase, including legacy uploads, retries and restricted GIS readback. No hosted data or immutable form definition was changed.
Read first: `contracts/form-definition.schema.json`, `contracts/forms/*.json`, `contracts/forms/cases/*.json`; `mobile/src/forms/engine.ts` (the reference behaviour); `src/fieldmaps_api/domain/forms.py`.
Do:
1. Rewrite `domain/forms.py` to parse the canonical definition with Pydantic models that mirror the JSON Schema. That schema is generated in `io: "input"` mode (CON-02).
   - Use `extra="ignore"` and the same defaults as the zod schema, so the server accepts every definition the device accepts.
2. Evaluate conditions (`answered`, `equals`, `notEquals`, `includes`, `all`, `any`) and dynamic option sets exactly as `engine.ts` does.
3. Validation rules:
   - answers keyed by question `id`;
   - **drop** answers to hidden questions, and report their ids as `pruned` in the per-operation result, rather than rejecting the observation;
     - This matches contract rule 2.
     - A client/server parity bug then loses one hidden answer, never the whole record.
   - require a question only while it is visible;
   - apply type checks for `one`, `many`, `text` and `number`.
4. Run every shared case file from `contracts/forms/cases/` in pytest, and match every expected result.
5. Historical BE-10 acceptance retained `shell-v1` through a stored-`fields` adapter. Superseded by the [2026-10-17 cleanup](../docs/reviews/final-cleanup-2026-10-17/implementation.md): fresh shell initialization is canonical; do not restore the experimental adapter.
   - A migration must not rewrite it: published definitions are immutable (DB-09).
   - The two verified hosted records must still read back.

Done when: all shared cases pass in both pytest and Vitest (CON-02), and the old upload tests pass.

### BE-11: Instrument endpoints
Status: done (2026-10-07) · Phase 2 · Size M · Depends: BE-10, DB-09 · Blocks: BE-17, WEB-09
What now works (`routers/forms.py`, `services/forms.py`):
- `GET/POST /v1/projects/{p}/forms`, `POST …/forms/{form_code}/versions` (the next draft, copied from the newest version unless a definition is sent), and `GET/PUT/DELETE …/form-versions/{code}` with `POST …/publish` and `…/retire`. Versions are addressed by their code (`inventory-v2`), the name devices and exports already use, so a version id from another project can never be named.
- Every definition is stamped with its code and state and checked by `FormDefinition` before it is stored, and again at publication; a 422 names up to eight problems. Form bodies may be 1 MiB.
- Writes need a manager of the project (403); reads by a non-member are 404, as for every project route.

Verified by: `tests/test_workspace_api.py` (create, edit, refuse a broken definition, publish Janet's inventory definition from `contracts/forms/`, frozen after publication, next draft, discard, retire, observers never see drafts, another organization's manager refused).
Do:
1. `GET /v1/projects/{p}/forms` and `GET …/forms/{f}/versions` are for any member. They list published and retired versions; drafts are listed for managers only (DB-09's policies).
2. `POST /v1/projects/{p}/forms` and `POST …/forms/{f}/versions` are for managers. The second creates a draft from JSON, validated with BE-10's parser, and the response lists every problem found.
3. `POST …/versions/{v}/publish` calls `fieldmaps_private.publish_form_version(p, v)`, passing the project from the URL.
   - The function itself checks the role, the state and that the version belongs to that project.
   - Once GIS-01 lands, it also generates the typed GIS view; nothing changes in the API.
   - `POST …/versions/{v}/retire` calls `retire_form_version`.
4. Add the rows to QA-01, including: a manager of org B publishing org A's version id gets 404.

Done when: the lifecycle is covered by tests, and publishing Janet's definition from `contracts/forms/` succeeds locally.

### BE-12: The sync upload endpoint for PowerSync
Status: todo · Phase 2 · Size L · Depends: BE-10, DB-10 · Blocks: MOB-10, QA-03
Reconciled scope (2026-10-15): `/v1/sync/upload` and PowerSync remain unimplemented. The earlier legacy `PUT`/body-hash conversion proposal is superseded by CON-06/BE-22 and the pre-launch policy; do not restore a flat serializer or a second observation contract.
Read first: [the sync plan](../docs/plan/sync-powersync.md), [canonical bound upload contract](../docs/plan/zone-boundaries/contract.md), current `services/collection.py`, and DB-10’s rejection schema.
Do:
1. Accept a batch of raw operations and validate each independently, reporting accepted/replayed/rejected results per operation. Preserve the exact current site/package/zone/form bindings and `observation-jcs-1` normalization/fingerprint semantics through the one trusted insert boundary.
2. Use one caller transaction per operation and a savepoint for the observation write, so validation/constraint rejection can persist its structured rejection after rolling back the failed insert. Already-committed operations survive a later transient 503.
3. Reauthorize replay with the current caller and exact body; never reassign another account’s data or transform an old experimental practice payload into a current bound record. Clear prior rejection entries on an accepted replay only within authorized scope.
4. Keep malformed/unsupported/permanent operation failures local to that result; return 401 for invalid authentication and 503 for transient infrastructure faults, without misclassifying an outage as a permanent record rejection.
5. Add real restricted-role tests for mixed batches, lost responses, duplicate UUID/body conflicts, retired bound forms, cross-tenant rejection visibility, concurrency and transient recovery. Coordinate current-store transition with MOB-11 and per-record result/account verification with MOB-10.

Done when: mixed batches and replay are accepted/rejected independently, a rejected operation cannot prevent a later valid one, current bound attribution/fingerprints remain unchanged, and QA-01/QA-03 cover the new sync surface. Existing foreground bound-upload work remains MOB-29 and must not wait for an unimplemented PowerSync service.

### BE-13: Sites, zones and packages in Storage
Status: doing (step 1 in place 2026-10-07; Storage remains) · Phase 2 · Size L · Depends: DB-12 · Blocks: DB-14, GIS-07, MOB-14, OPS-15, WEB-08
Zone-feature integration (reconciled 2026-10-15): BE-22 supersedes BE-18’s earlier route shape and owns current managed-site publication and serialized version allocation under [ZONE-BOUNDARIES.md](ZONE-BOUNDARIES.md). Those rules supersede the mutable-zone/current-pointer and retry-max-version steps below for managed sites. Storage migration must retain/rehome every referenced historical archive; do not return 410 for a package needed by a draft or observation merely because it predates Storage.
Done so far: site discovery/create/edit and immutable package archives operate through BE-22’s UUID-addressed `/v1` contract. Current package zones include full geometry/anchors/digests; bounding boxes are not a readiness fallback. Current and historical packages bind exact forms. The remaining work here is Storage delivery, retention-safe archive relocation, imagery policy and its acceptance; the earlier mutable zone/current-pointer algorithm is superseded by BE-22’s finalizer.
Needs user: a Storage S3 access key (Project Settings → Storage), provided as a runtime Secret File. It is never committed.
Read first: `domain/packages.py`, `services/sites.py`, `repositories/sites.py`, BE-22 and DB-12. Re-read current functions rather than relying on historical line numbers.
Remaining work:
1. Move archive delivery to Storage with immutable issuer/project/site/package/digest identity. Preserve the existing UUID-addressed discovery, complete geometry, explicit pointer and trusted publication/version allocation; no `max+1` retry or direct pointer update replaces those mechanisms.
2. Copy and verify original bytes/digests for every referenced historical archive before retiring inline storage (DB-14). Do not answer 410 for a package required by a draft/observation because it predates Storage.
3. Implement signed download URLs and the web archive transfer against a Storage stub and real authorized acceptance. Exact package identity and digest remain the download contract; incomplete Storage writes cannot activate a package.
4. Finish configurable imagery policy and separately approved Training/staging package-delivery acceptance. Uploading a new package never rewrites historical references.

Done when: Storage-backed current/historical package downloads preserve exact bytes/digests and authorization, failed writes preserve the old current pointer, and local tests plus the approved staging acceptance pass. The underlying zone schema/geometry/publication work is already BE-22/DB-19, not remaining BE-13 work.

### BE-14: Analysis: observation list, summary, exports
Status: done (2026-10-15; source and disposable local acceptance) · Phase 3 · Size L · Depends: BE-10, DB-10 · Blocks: WEB-10, WEB-11, WEB-12
Scope reconciliation (2026-10-15): BE-20 delivered cursor pagination, summary and complete exports; BE-22 moved them onto the sole `/v1` surface. The viewport (`bbox`) filter and its tests are BE-14's remaining work and WEB-10's only remaining backend prerequisite. WEB-11 already consumes the summary.
Done so far: `GET /v1/projects/{p}/observations` returns the cursor envelope ordered by `(observed_at DESC, id ASC)`, with `limit` at most 500. List, `/observations/summary` and `/observations/export?format=csv|geojson` share `site_id`, `package_id`, repeated `zone_id`, `round_type`, `observer`, `observed_from` and `observed_before` filters. Historical metadata, CSV codebook column order, complete export scope and authorization are covered by BE-20's tests; see [ZONE-BOUNDARIES.md](ZONE-BOUNDARIES.md).
Do:
1. Add optional `bbox=west,south,east,north` in WGS84 degrees to the shared filters. Reject nonfinite, out-of-range, reversed and empty bounds.
2. Use `ST_Intersects` on observation `geom` and `ST_MakeEnvelope(...,4326)`, with inclusive boundaries. Preserve RLS; the restricted-role planner currently uses a project index before the spatial predicate rather than the geometry GiST index. Inventory has no event geometry and remains outside viewport point queries.
3. Apply the same bbox to pages, totals, summary and complete exports, and bind cursors/export metadata to that scope. Preserve authorization and all existing filter semantics.
4. Test valid/invalid bounds, point boundaries, Inventory exclusion, paging, scope changes, export agreement and viewer/tenant isolation through real local HTTP.

Done when: existing paging/export tests and bbox acceptance pass; generated OpenAPI and both client declarations include the optional bbox query. Hosted/browser/device acceptance remains separate.
Verified (2026-10-15): `bbox` scopes pages, totals, summaries and complete exports consistently, including inclusive point boundaries, Inventory exclusion, normalized cursor identity and safe rejection of invalid bounds. A signed loopback HTTP viewer scenario verifies selective filtering, tied pagination, CSV/export metadata agreement and tenant isolation. `pnpm backend:check`, `pnpm backend:test ZONE_API_REHEARSAL=1` (676 tests), `pnpm db:test ZONE_REHEARSAL=1`, both client typechecks and `pnpm plan:check` pass. A second OpenAPI/client declaration generation is byte-identical. No hosted deployment or browser/device acceptance is claimed.
Completion scope: this closes viewport support on the existing BE-20/BE-22 analysis contract. Export audit integration remains pending DB-13; request logs are not a research audit trail. Any broader clustering or domain-specific analysis needs separately specified product requirements. Browser and hosted acceptance remain separate gates. Exports continue to fail explicitly at resource limits rather than returning silently truncated results.

### BE-15: GIS access information
Status: todo · Phase 3 · Size S · Depends: GIS-02 · Blocks: WEB-12
Do: add `GET /v1/projects/{p}/gis-access` for managers.
- It lists that project's reader grants (role name, created, expires, revoked) and the public connection settings (host, port, database, service name, view names), with **no passwords**.
- It reads `fieldmaps.gis_reader_grants` through the manager policy that GIS-01 adds for `fieldmaps_api`.

Done when: the tests pass, and the response never contains a secret.

### BE-16: Name the caller in every role-check query
Status: done (2026-09-26) · Phase 0 · Size S · Depends: none · Blocks: DB-05
What now works:
- **Role checks name the caller.** `PROJECTS`, `UPLOAD_TARGET` and `PACKAGE_TARGET` in `backend/src/fieldmaps_api/queries/{tenancy,collection,sites}.py` filter on `m.user_id = fieldmaps.request_user_id()`. The API's role checks stay correct when DB-05 lets managers read other members' rows. Without this, a viewer on a project that has a manager passes the manager check; that was reproduced against real PostGIS.
- **The package list works.** `GET /v1/projects/{p}/packages` failed on every call with 503, because asyncpg cannot infer a type for the bare `:site IS NULL`. It now casts the site filter to text.
- **The SQL suite is green again.** `database/tests/run.sql`'s ledger assertion expected three migrations, and had been failing since `0004`. It now asserts the exact ordered version list.

Verified by:
- the 19 local SQL assertions;
- all 59 API tests, via `make -C database api-build api-test`;
- Ruff and BasedPyright.

### BE-18: Expose persisted zone drafts and publication
Status: done (2026-10-11; source and disposable local acceptance only) · Phase 3 · Size L · Depends: DB-16 · Blocks: BE-19
Verified: Persisted manager draft lifecycle with strong ETags/CAS, authoritative PostGIS validation, bounded archive subprocesses, shared atomic finalization for draft publication and managed imports, immutable historical-zone reads, v2 capabilities and frozen v1 package discovery. Actual format-2 ZIP geometry/anchors/digests match DB snapshots; retained ground/paths/trees bytes and old archives/observation hashes/receipts stay unchanged. Publication replays return the original result after later publication and reauthorize the caller. The 503-test full backend suite passed against fresh restricted-role PostgreSQL/PostGIS; 14 final focused checks passed after rehearsal isolation guards and both client runtime parsers were tightened. Database rehearsal passed 417 SQL/Auth-hook assertions, six separate-session races and 2,545 Node 24 coordinate comparisons. Ruff/BasedPyright, both client typechecks, 241 web unit tests, 51 mobile compatibility tests, client adapter lint/format checks, stable repeated OpenAPI/type generation, shell syntax and diff checks passed. Live loopback HTTP used signed JWTs and competing managers. Specification/code-quality self-review resolved raw managed geometry preservation, authorization, stale-base/replay order, legacy discovery/import races and hard cancellation. `zone_publication_enabled` remains false in runtime defaults; per-process limits require shared storage before multiple replicas. BE-19 owns strict bound v2 upload/fingerprints/receipts; BE-20 owns complete filtered reads/exports. Hosted migrations, browser/device/QGIS acceptance and publication rollout remain separately gated. No commit, persistent database reset, secret access or deployment.
Correction acceptance (2026-10-11): F1–F4 of the principal audit now have durable regression coverage: signed HTTP revocation/publication races in both orders, draft-create/publication lock ordering and replay, explicit successor play/inventory bindings and retirement guards, exact string import IDs with unchanged state on refusal, and metadata-only managed discovery plus bounded legacy caching outside transactions. Contract/OpenAPI/client declarations describe the new optional managed-import inventory choice. The final disposable full suite passed 549 tests; Ruff/BasedPyright and both client typechecks passed. Suite and quality evidence are recorded in [the correction report](../docs/reviews/zone-boundaries-2026-10-11/fixes.md). Publication defaults remain disabled; hosted deployment and feature browser/device/QGIS acceptance are separate.

Owner: API agent.
Read first: [Master plan](../docs/plan/zone-boundaries/README.md) and [component specification](ZONE-BOUNDARIES.md).
Do: Implement draft lifecycle, conditional writes, geometry validation, publication, history/capabilities and format-2 archives; unify managed import activation.
Done when: Live local HTTP workflow persists and publishes; conflicts/replays preserve current state; archive and DB shapes agree.
Verify: pnpm backend:check and backend:test; contract coordinator regenerates OpenAPI/types.

QGIS-first map setup adds a separate incomplete manager setup before publication, including first-map outline/zone authoring and resumable source recovery. Local implementation and verification: [setup evidence](../docs/reviews/qgis-first-map-setup/README.md). Hosted release remains a separate gate.

### BE-19: Bind new uploads to historical zone packages
Status: done (2026-10-11; source and disposable local acceptance only) · Phase 3 · Size L · Depends: BE-18 · Blocks: BE-20, GIS-09
Owner: API agent.
Read first: [Master plan](../docs/plan/zone-boundaries/README.md) and [component specification](ZONE-BOUNDARIES.md).
Do: Implement strict v2 upload, package/zone/form checks, point coverage, inventory semantics and bound receipts; preserve v1.
Done when: v7 upload after v8 and old lost-receipt retry pass; cross-site and protocol conflicts fail safely.
Verify: Backend checks and local API/SQL tests with old/new payloads.
Verified: Strict v2 uploads bind the exact historical package/zone/form, use frozen RFC 8785 fingerprints before answer pruning and return receipts after commit. Superseded packages, retired frozen forms and archived projects accept authorized late work; point coverage and Inventory anchors remain server-authoritative. V1 hashes and lost-receipt replays remain unchanged, including pre-adoption records. Both protocols reject owner/project/protocol/content collisions and recheck authorization under account/organization locks. Disposable full backend rehearsal passed 604 tests; 15 affected API/live-HTTP tests passed after the final nullable legacy-package readiness correction. SQL rehearsal passed 425 assertions, 2,545 coordinate comparisons and six publication races. Ruff/BasedPyright, both client typechecks, stable contract regeneration, specification review and code-quality review passed. [Acceptance evidence](../docs/reviews/zone-boundaries-2026-10-11/be19.md) records the boundaries. Hosted rollout, device retention and browser/QGIS acceptance remain separate; publication defaults off. BE-20 is now unblocked for historical reads and complete exports.

### BE-20: Add historical-zone queries and complete exports
Status: done (2026-10-11; source and disposable local acceptance only) · Phase 3 · Size L · Depends: BE-19 · Blocks: QA-07
Owner: API read agent.
Read first: [Master plan](../docs/plan/zone-boundaries/README.md) and [component specification](ZONE-BOUNDARIES.md).
Do: Implement v2 list/detail/cursor, common server filters, summary and consistent bounded exports.
Done when: More than 500 matching records are queryable/exportable without hidden truncation; historical labels and inventory support remain correct.
Verify: API tests for filters, cursor ties, RLS, dates, export limits and query plans.
Verified: V2 historical list/detail, mixed-direction cursors, exact same-statement counts, shared authorized filters, grouped summary and complete snapshot ZIP exports. Recorded labels, raw form definitions, Inventory null geometry and explicit anchors remain historical; v1 behavior stays unchanged. Fresh specification review corrected per-version/set codebooks, extension-property preservation, reserved answer columns and source-size gating before SQL row rendering. Disposable isolated full backend rehearsal passed 678 tests in 368.15 seconds; final focused acceptance passed 73 tests in 88.87 seconds. Ordinary HTTP CSV exported 10,000 rows in 6.977 seconds; 10,001 rows failed explicitly. Actual 32 MiB asset/archive guards and one-byte excesses, 64 MiB source refusal, restricted-role query plans, concurrent snapshot consistency, Training RLS and signed disconnect/deadline cleanup passed. SQL rehearsal passed 425 assertions, 2,545 coordinate comparisons and six publication races. Ruff/BasedPyright, both client typechecks, stable contract regeneration, fresh specification and code-quality reviews, formatting and plan checks passed. [Acceptance evidence](../docs/reviews/zone-boundaries-2026-10-11/be20.md). Hosted/browser/device/QGIS acceptance remains QA-07 and publication defaults off. WEB-39 now needs WEB-36 before adopting these reads; WEB-41 follows WEB-39 for summary/export integration.

### BE-21: Rename the API's internal FieldMaps identifiers
Status: todo · Phase 4 · Size M · Depends: DB-17 · Blocks: none
Needs user: the same window as DB-17. Render's `database_url` user and its Secret File change with it.
Read first: DB-17; `backend/README.md` (Deploy it).
Do:
1. Move `backend/src/fieldmaps_api/` to `decamark_api/`. Update the imports, the module paths in `Dockerfile`, `Makefile`, `scripts/e2e-local.sh` and the READMEs, and the `backend/src/fieldmaps_api/…` paths that web, mobile and QGIS comments cite. Rename the `fieldmaps-api` project in `pyproject.toml` and regenerate `uv.lock`.
2. Point every `config*.json` `database_url` at the renamed role, and rename the `fieldmaps-api-password` and `/run/fieldmaps-secrets` paths. Set the `decamark.*` request settings that DB-17 introduces.
3. Rename the internal names: the `fieldmaps-test.invalid` and `fieldmaps-web.invalid` test origins, the `fieldmaps-import-` temporary prefix, the `fieldmaps_request_id` scope key, and the container's `fieldmaps` user.
4. Run `pnpm contracts:generate`.

Done when: `pnpm backend:check` and `pnpm backend:test` pass against a local stack carrying DB-17, and `grep -rni fieldmaps backend` finds only history.

### BE-22: Serve one zone API path
Status: done (2026-10-12; source and disposable local acceptance only) · Phase 3 · Size L · Depends: CON-06, DB-19 · Blocks: DB-18, MOB-29, MOB-33, WEB-28, WEB-29, WEB-35, WEB-36, WEB-39, WEB-42, WEB-43
Owner: API agent; the contract coordinator regenerates types.
Read first: [contract](../docs/plan/zone-boundaries/contract.md) (whole document); [pre-launch policy](../docs/plan/README.md#pre-launch-compatibility-policy-2026-10-11); `backend/src/fieldmaps_api/routers/{sites,collection,zones,observation_analysis}.py`.
Do: Move the `/v2` behaviour onto the `/v1` paths and delete the old `/v1` site-list, observation-upload and observation-list behaviour, `LEGACY_SELECTION`, format-1 preparation and `supported_format`, unmanaged uploads, the adoption bootstrap, `assignment_basis` and legacy filters, the v1 fingerprint and `schema_version`, and `zone_publication_enabled`. Address sites by UUID on every route. Add the contract's new fields: draft `etag`, `current_package_version` and display names; validation `geometry_sha256` and `change`; publication `current_package_id` and `replayed`; package list `site_id` filter and publication metadata; `GET /sites/{site_id}`; first-upload identity mapping with `expected_current_package_id: null`. Rename the zone `DraftCreate` models so OpenAPI names do not collide. Delete tests that assert removed behaviour.
Done when: OpenAPI has no `/v2` path; the live local workflow (upload v1, edit, publish v2, bound upload, filtered read and export) passes against the DB-19 baseline; `pnpm contracts:generate` is stable on a second run.
Verify: `pnpm backend:check`, `pnpm backend:test`, `pnpm db:test`, and the coordinator's regeneration.
Verified: The runtime and OpenAPI expose only the current `/v1` zone API; the local suite covers package import, draft edit/publication, bound upload, historical reads and exports. OpenAPI and both generated client declarations stayed byte-identical after a second regeneration. Backend checks passed; the disposable full backend suite passed 600 tests before final review fixes, and the post-fix focused API/OpenAPI suite passed 58 tests. The disposable PostgreSQL 17/PostGIS baseline rehearsal passed its SQL, geometry and publication-race acceptance. Web and mobile typechecks still identify consumer updates in their dependent tasks. No hosted deployment or client-device acceptance was performed.

## Pilot readiness from the frontend audit (added 2026-10-22)

From the [frontend audit](../docs/reviews/frontend-audit-2026-10-17/REPORT.md) and decisions D31–D32. Ordering is in [docs/plan/pilot-readiness.md](../docs/plan/pilot-readiness.md).

### BE-23: A refused map package says why
Status: done (2026-10-28) · Phase 4 · Size M · Depends: none · Blocks: QA-08, WEB-60
Added 2026-10-22 (audit C04, ranked second). Reproduced in the browser: a `.qgz` with an "ESRI World Imagery" XYZ layer passes Read project (the slot is badged Ready), then Upload returns `422 validation_failed {issues:[{code:"invalid_structure", zone_ids:[]}]}` and the web says a zone's rings are malformed. The imagery check's exact detail (layer and host) is dropped at four points. Every worker-side `PackageError` (publication extent, the 16 MB archive limit, project parse errors) gets the same ring message. The lab's own `qgis/fall-creek/qgis_project.py` turns on ESRI World Imagery, and `docs/QGIS-Base-Map-Testing.md` tells managers to add an XYZ basemap.
Read first: D35; `src/fieldmaps_api/domain/zone_archive.py:229-231` (`prepare_import_base`); `domain/zone_archive_worker.py:48-49`; `services/zone_archives.py:24,48-50`; `domain/zone_publication.py:224-226`; `domain/packages.py:237-296` (`_check_imagery_licence`); `domain/project_worker.py:46-56`; web `src/features/packages/UploadStep.tsx:147-181` (its final branch already shows `failure.detail`); `cloud/w3/skeptic-C04/` in the audit evidence.
Do:
1. `prepare_import_base` raises the blocked checks' detail, not the generic sentence.
2. The worker writes `str(e)` of a `PackageError` to `error.txt` before `exit(2)`; `zone_archives.py` re-raises with that text.
3. `zone_publication.py` answers `validation_failed` with that message and no issues; real ring errors keep `invalid_structure` with zone ids from SQL validation.
4. Online background maps ask first (D35). `PackageRequest` (`zone_import_schemas.py`) gains `leave_out_online_basemaps`: the names of the layers the manager agreed to leave out, empty by default. In `_check_imagery_licence`, a network layer named there becomes a `warning` check: "<layer> (<host>) is an online background map. It was not uploaded; observers see the vector layers only." Any other network layer stays `blocked`, and `zone_publication.py` answers `422` with the code `online_basemap_unconfirmed` and the layers (name and host) in the body, so the web can ask and send again. Read project (`project_worker.py`) marks the same layers with that kind and their host, so the web can ask before the first send. Check that a refused request stores nothing under its `request_id`, so the confirmed retry may reuse it. Record the field, the code and the issue kind in `contracts/openapi.json` and regenerate both API type files (`pnpm contracts:generate`). Files the institution holds keep today's check.
5. Correct `docs/QGIS-Project-Import.md:5` and `docs/QGIS-Base-Map-Testing.md`, which say a blocked package keeps its reasons (none is stored).
Done when: every worker-side refusal (extent, archive size, project parse) reaches the web with its own message, never the ring copy; an unclosed ring still shows the ring copy; a package whose project has an online background map and no `leave_out_online_basemaps` is refused with `online_basemap_unconfirmed`, names each layer and host, and publishes nothing (`test_site_packages.py::test_an_unlicensed_source_is_rejected_without_publishing` and `test_workspace_lifecycle.py::test_invalid_new_source_does_not_replace_a_sites_ready_package` assert this); the same package with those layers named publishes, and its version's checks hold the warning naming each layer (a new test); a second network layer that was not named is still refused; Read project marks online background maps with their host.
Verify: `pnpm backend:check`, `pnpm backend:test`, `pnpm contracts:generate` leaves no diff after the commit. WEB-60 covers the browser.
Done 2026-10-28: a refused package says why. Every worker-side refusal (publication extent, the 16 MB archive limit, project file errors, blocked checks) reaches the caller as `422 validation_failed` with its own sentence as the message and no `issues`; only a shape the worker cannot read keeps the zone-ring `invalid_structure` issue. An online background map in the QGIS project now asks first (D35): `PackageRequest.leave_out_online_basemaps` names the layers the manager agreed to leave out; a named layer publishes and the version's `imagery-licence` check is a `warning` naming it with its host, and any other one refuses the request with `422 online_basemap_unconfirmed` and `details.layers: [{name, host}]`, with nothing stored under the `request_id`, so the confirmed retry reuses it. Read project marks the same layers `kind: "online_basemap"` with their `host`. Files the institution holds keep today's check.
Verified 2026-10-28: the new and corrected tests failed on the base source (`e79b83d`: 6 of 18 in `test_site_packages.py` and `test_workspace_lifecycle.py` against a disposable PostgreSQL 17/PostGIS database; 7 in `test_zone_archive_process.py` and `test_project_import.py`, plus an import error in the new `test_online_basemaps.py`) and pass now: the two named tests assert the code, the layer and host and that nothing published, a new test publishes the same package with the layers named and reads the warning check back, a second unnamed layer is still refused, project parse, entity, extent and archive-size refusals keep their own message, and an unclosed ground or zone ring keeps the ring issue. The full backend suite on a disposable database (`ZONE_API_REHEARSAL=1 pnpm backend:test`) passed 1051 tests; `pnpm backend:check`, `pnpm web:check`, `pnpm mobile:check`, `pnpm forms:parity` and `pnpm plan:check` passed; a second `pnpm contracts:generate` left OpenAPI and both client declarations unchanged. `test_workspace_lifecycle.py::test_invalid_new_source_does_not_replace_a_sites_ready_package` used to pass for the wrong reason (an unrelated zone-identity clash) and now names the first version's zone, so it reaches the package checks. Not run: the browser (WEB-60 covers it), any hosted check, and `pnpm db:test` (no SQL changed). The web's errors.ts and the collector's errors.ts each gained the one `online_basemap_unconfirmed` entry the generated code list requires.
Verified 2026-11-06 (review follow-ups): a tile URL that `urlparse` rejects (an invalid IPv6 bracket such as `https://[abc].tile.openstreetmap.org/...`) no longer stops Read project: it is listed as an online background map with no host, and an upload asks the same question (`online_basemap_unconfirmed`, host null) instead of answering 503. Each layer is read on its own, so a projected paths layer, a trees feature with no readable shape and a feature whose attribute is a list or a nested value are refused with a sentence naming the layer and the feature, never the zone-ring copy; a malformed ground or zone shape keeps the ring issue. The new tests failed on the previous head (11 of 57, and the list-attribute case 1 of 4) and pass; the full suite on a disposable database passed (1062) before the list-attribute wording, which then passed `test_online_basemaps.py` (14) and `pnpm backend:check`.

### BE-24: Forms exist only in the current canonical format
Status: done (2026-11-07; full disposable-database suite, checks and parity green; no device check needed) · Phase 4 · Size M · Depends: CON-07 · Blocks: BE-25, BE-28, MOB-43, OPS-19, WEB-56
Added 2026-10-22 (D32). Commit `b93a2b2` restored `domain/legacy_forms.py` and the fields-only branches to preserve hosted rows; D32 resets those rows instead.
Read first: `src/fieldmaps_api/domain/forms.py` (the `legacy` discriminator and `validate_legacy_answers`), `legacy_forms.py`, `form_definition.py`, `observation_export_columns.py`; CON-07.
Do: delete `legacy_forms.py` and every fields-only branch; validate every form write and every served definition against `contracts/form-definition.schema.json` at CON-07's current schema version; serve `schema_version` beside `definition` on every payload that carries a definition (form version detail, package forms, historical observation detail), never inside it (templates do not exist yet: BE-25 serves the number beside them); a write may omit `schema_version`, which means the current version, and a write that names another version, or `null`, is refused with the typed code `unknown_schema_version` (add its row to the error table in docs/plan/contracts.md and its copy to both clients' `errors.ts`, per CON-04); accept exactly what the clients accept: a JSON number equal to the current version (the clients' JSON readers cannot tell `1.0` from `1`, so both are current), never a boolean or a string, and add a `1.0` case to `contracts/forms/definition.cases.json` so the three runners agree; regenerate OpenAPI and both clients' types; rewrite the Python case runner's `type(version) is int` check to the same rule. Hold the hosted API until OPS-19: once deployed, it refuses the fields-only hosted versions, which only OPS-19's reset removes. Render deploys master's head on every commit that lacks `[skip render]` and on every manual deploy, so BE-24's own squash commit and every commit that reaches master after it carry `[skip render]`, and nobody deploys the API by hand, until OPS-19 deploys master's head (pilot-readiness.md, "Deploys before OPS-19").
Done when: no backend module or test references the fields-only format; the canonical form cases in `contracts/forms/cases` pass; the API refuses every schema-version case in `contracts/forms/definition.cases.json` that is not current, and `backend/tests/test_form_definition_cases.py` checks that real refusal instead of comparing numbers; the API accepts the current cases (including `1.0`) and a write that omits `schema_version`, and refuses `true` and `"1"` even though pydantic's lax mode would coerce them; every OpenAPI schema with a `definition` has a sibling `schema_version`; `pnpm contracts:generate` leaves no diff.
Verify: `pnpm backend:check`, `pnpm backend:test`, `pnpm contracts:generate`, `pnpm forms:parity`.
Done 2026-11-07: the API reads, validates, serves and exports canonical definitions only. `domain/legacy_forms.py`, the `legacy` discriminator, `validate_legacy_answers`, the fields-only export branch and the `StoredFormDefinition` union are deleted; every stored definition (served form detail, historical observation detail, bound uploads, and the export, which checks every form in its snapshot before the worker starts so the typed error reaches the client instead of `export_scope_too_large`) is parsed as canonical, and one that is not is refused with `422 validation_failed` (`details.fields[0].id` is `definition`), never a 500 and never served. Package forms carry bindings only, no definition. Writes accept the current version as a JSON number (`2`, `2.0`) or no number, and refuse `true`, `false`, `"2"`, `null` and every other number with `unknown_schema_version`; `contracts/forms/definition.cases.json` gained the `2.0` case and four more refusals (`1`, `2.5`, `"2"`, `false`), and `test_form_definition_cases.py` now sends each case to the real create, draft and save routes instead of comparing numbers. Every OpenAPI schema with a `definition` has a sibling `schema_version` (tested). The error table in docs/plan/contracts.md gained the `unknown_schema_version` row; both clients' `errors.ts` already carried its copy. Owner decision 2026-10-28: D32 stands over docs/decisions/0002. The schema-2 operator preflight (`form_schema_preflight.py`, with its own parser `form_schema_fields_only_parser.py`, imported by nothing on the API path) is the one remaining place that recognises fields-only rows, only so the interim hosted schema-2 migration before OPS-19 can classify them; it and its tests go after OPS-19's reset removes the hosted rows. The tooling, `supabase/repairs/` and the `test_schema2_*` tests are kept. Hold the hosted API until OPS-19 (D36); the squash commit carries `[skip render]`.
Verified 2026-11-07: the full backend suite on a disposable PostgreSQL 17 database passed on the tree merged with master b3ae869 with the export fix (1073 passed; `DECAMARK_REHEARSAL_IMAGE=... sh database/zone-api-rehearsal.sh`); that run had an earlier, weaker version of the export test, and the final refusal and export tests were then run alone (7 passed; after the review, the refusal file and `test_published_form_compatibility.py`, 15 passed); `pnpm backend:check`, `pnpm forms:parity`, `pnpm web:check`, `pnpm mobile:check`, `pnpm --dir web test:unit` (518 pass), the mobile `src/data/api` and `src/forms/definition-cases.test.ts` tests (64 and 74 pass) and `pnpm plan:check` passed; a second `pnpm contracts:generate` left OpenAPI and both client declarations unchanged. Regression proof, stated honestly: the master source (3168092) already refused every non-current version through `require_current_schema`, so the rewritten `test_form_definition_cases.py` (81 tests, with the new cases) passes on master as well as after; what failed on master is `test_non_canonical_definition_refusal.py`: a stored non-canonical definition was served (GET 200; the copy `POST /forms/{code}/versions {}` was already refused on master), and the export of a form that is non-canonical or at schema 3 answered `export_scope_too_large` instead of the form's own refusal (1 failed on 3168092 for the read; the export cases failed before the export fix and pass after). The deleted tests exercised only the runtime fields-only path (`test_fields_only_history.py`, `test_stored_form_compatibility.py`); `test_published_form_compatibility.py` also covers canonical history and stays. Not run: any hosted check, and `pnpm db:test` (no SQL changed). Follow-ups: schema-1 canonical rows are refused by form read and observation detail (`unknown_schema_version`) but accepted by a new record commit and by export, against CON-07 rule 3 (such rows only arise from manual SQL after the schema-2 migration); a receipt replay of an upload accepted earlier returns 200 by design before the target is validated; `database/tests/test_audit_forward_api.py` (explicit pre-audit-schema harness, not run by CI or here) now seeds a canonical decimal form instead of a fields-only one, but it is stale: it runs on a schema-1 database, so the decimal question reads as an integer and the API's schema-1 refusals fail its 200 assertions, before and after BE-24; `mobile/src/sync/fields-only-outbox.test.ts` is now orphaned from the Python runner; `database/fields-only-inventory.sql` is unreferenced by tests; historical schema-1 canonical interpretation in `stored_form_versions.py` remains (CON-07 rule 3 says no reader accepts two versions).

### BE-25: Form templates come from the database
Status: done (2026-11-08; API tests, full disposable-database suite and checks green; the web half of the last Done-when item is WEB-56; no device check needed) · Phase 4 · Size S · Depends: BE-24, DB-20 · Blocks: WEB-56
Added 2026-10-22 (D32). The web's "start from" templates are compiled from `contracts/forms/*.json`.
Read first: DB-20; CON-07 and `contracts/README.md` ("Form schema version"); BE-24's served-payload shape; `web/src/features/forms/templates.ts`; the forms routes in `src/fieldmaps_api`.
Do: add `GET /v1/form-templates` (signed-in managers; returns title, summary and canonical definition from DB-20's table, with `schema_version` from DB-20's column served beside `definition`, never inside it, as BE-24 does for form versions); regenerate OpenAPI and types. Its squash commit, like every commit that reaches master until OPS-19, carries `[skip render]` (see BE-24).
Done when: an API test returns the seeded templates and refuses an anonymous caller; each template carries `schema_version` beside `definition`, equal to the current version, and BE-24's check that every OpenAPI schema with a `definition` has a sibling `schema_version` still passes; the web can start a draft from a template read from the API.
Verify: `pnpm backend:check`, `pnpm backend:test`, `pnpm contracts:generate`.
Done 2026-11-08: `GET /v1/form-templates` (`routers/form_templates.py`) lists DB-20's `fieldmaps.form_templates` as code, title, summary, `schema_version` and canonical `definition`, with the number beside the definition. "Manager" for a list that belongs to no organization means an owner or admin of an organization or a manager of a project (`MANAGES_ANYTHING`, the same role functions the project routes use); the check runs before the read, so an observer-only, viewer-only or member-only account gets 403 `role_required` and an anonymous caller 401. Each row is read by BE-24's `require_current_schema` and `historical_definition`, so a non-canonical row is a typed 422 `validation_failed` on `definition` and a row at another schema number a 422 `unknown_schema_version`, never a 500; one such row refuses the whole list (it fails closed, as BE-24 does for a form version; templates change only by migration). `contracts/openapi.json` and both generated type files are regenerated, and `contracts/README.md` now says the API serves templates while the web list still compiles `contracts/forms` until WEB-56. The test `test_a_manager_starts_a_draft_from_a_template_through_the_create_route` reads a template and creates a draft from its definition and `schema_version` through the real create route (201). The web screen that does this is WEB-56.
Verified 2026-11-08: `backend/tests/test_form_templates.py` failed 9 of 9 on master db79d95 (404) and passes after (10 of 10 with the later schema-version case); the full backend suite on a disposable PostgreSQL 17 database passed clean on the head before that case was added (1082 passed, adversarial review run); BE-24's check that every OpenAPI schema with a `definition` has a `schema_version` still passes; `pnpm backend:check`, `pnpm contracts:generate`, `pnpm web:check`, `pnpm mobile:check` and `pnpm --dir web test:unit` pass. Adversarial review: round 1 FAIL on one README sentence that claimed the web already reads templates from the API (fixed); code, roles and refusals confirmed.

### BE-26: Publish a site's next map from its retained archive with a newer form
Status: todo · Phase 4 · Size L · Depends: none · Blocks: WEB-48
Added 2026-10-22 (audit C11, UXW-4). A published form correction reaches observers only through a full QGIS re-upload with zone-by-zone confirmation, and `zone_publication.py` (~194-206) discards the per-zone `validation.zones[].change` it computes, so an older zones layer replaces web-edited boundaries without a note.
Read first: `domain/zone_publication.py`; `services/zone_archives.py`; the package import route; [zone contract](../docs/plan/zone-boundaries/contract.md); the D27 binding rules (records keep their package, zone and form versions).
Do: an endpoint that publishes map vN+1 for a site from vN's retained archive and zones with a newer published form version (and the same inventory form unless one is named), using the existing request id and `expected_current_package_id` rules; return the per-zone change summary from imports instead of discarding it.
Done when: API tests: rebind publishes vN+1 naming the new form; records bound to vN keep vN; a stale `expected_current_package_id` is refused; an import that changes a web-edited boundary reports it.
Verify: `pnpm backend:check`, `pnpm backend:test`, `pnpm db:test`, `pnpm contracts:generate`.


## Variable library and form templates

[Implementation plan](LIBRARY.md) · [Wire contract](../docs/plan/library/contract.md). BE-27 is merged and unblocks WEB-62. OPS-21 owns the hosted schema, starter content and authenticated read checks. The [current library sequence](../docs/plan/library/README.md#smallest-usable-release-2026-12-03) separates the first catalog release from the full source-tag, write and template work below.

### BE-27 — One complete library read and scoped usage detail
Status: done (2026-11-14; 27 focused tests, 6 corrected fixture regressions, backend checks, generated-type drift checks and both client type checks pass) · Post-pilot · Size M · Depends: CON-08, DB-21 · Blocks: BE-29, OPS-21, WEB-62
Read first: `LIBRARY.md` current facts, main read and permission matrix; `../docs/plan/library/contract.md`; `../supabase/LIBRARY.md`; tenancy and forms repositories.
Do: add org/project variable lists, entity detail and usage detail through normal routers/services/repositories; return every permitted variable with settings/sites/usage counts in one list request; separate entity ETags from usage. Use one grouped scoped form-tag scan, existing form-version RLS and generated OpenAPI types; until reference templates exist their usage array is correctly empty.
Done when: all four levels and full settings are returned without paging/search/N+1 calls, distinct-form counts and version links are correct for each role/context, empty versus failed reads differ, entity ETags do not vary with usage, and the 10× fixture's time/size is recorded.
Verify: focused restricted-role API/usage/role tests, `pnpm backend:check`, `pnpm contracts:generate` twice without drift, both client type checks and `pnpm plan:check`.

Verified BE-27: six read-only org/project list/entity/usage routes; source tags are direct SQL test fixtures and form schema remains 2. Fourteen-variable HTTP warm p95 17.274 ms / 11,304 bytes; 5,700-variable + 10,000-version × 100-tag stress p95 3,889.802 ms / 3,334,293 bytes. The stress case exceeds the proposed target; [complete evidence and limits](../docs/reviews/library-seed-and-read/README.md). No application writes, template changes or hand-written client code.

### BE-28 — Preserve source tags through the existing form lifecycle
Status: done (focused disposable API, shared form cases, backend checks and generation passed) · Post-pilot · Size M · Depends: CON-09, DB-22, MOB-53, BE-24 · Blocks: BE-30, WEB-65, WEB-66
Read first: `LIBRARY.md` source-schema handoff; `../docs/plan/library/contract.md` copy algorithm; `form_preconditions.py`; `domain/form_authoring.py`; current schema/version validators and CON-07.
Do: accept/preserve typed librarySource in canonical schema-3 definitions; advance API version/readiness checks and write defaults; preserve prose source and current question-ID column naming, refusing duplicate submitted data columns before normalization on new authoring without changing historical interpretation. Keep ordinary form save/create/publish routes and ETags, without resolving library IDs or comparing copied settings. Cover tag behaviour in current shared cases and generated contracts.
Done when: tagged and untagged schema-3 drafts save/read/publish; malformed tags or schema numbers refuse; deleted sources do not break forms; collection answers, upload bytes and export semantics are unchanged; no schema-2 fallback reader is added.
Verify: shared form cases, `pnpm forms:parity`, focused API form lifecycle tests and `pnpm backend:check`; regenerate OpenAPI/types and check drift; `pnpm plan:check`.
Verified: tagged drafts save, copy, publish and read through the existing ETag routes. Scoped usage counts only schema 3 copies, and exact observation replay and exports passed against a tagged published form. The disposable integration selection passed 187 tests, with focused readiness and scope checks also passing. Both OpenAPI generation runs matched.

### BE-29 — Variable create, replace and delete with typed refusals
Status: done (local verification 2026-12-17) · Post-pilot · Size L · Depends: BE-27, DB-23 · Blocks: BE-30, WEB-63, WEB-66
Read first: `LIBRARY.md` mutation pipeline/refusal matrix; `../docs/plan/library/contract.md` endpoint bodies and errors; DB-23; existing error helpers and strong preconditions.
Do: wire one/two-row create, whole-object replace and delete; bounded canonical settings validation, library ETags, locked proposed-state validation, SQLSTATE/constraint mapping and sanitized named blockers. Update both typed client error helpers/OpenAPI. Library creation never writes a form; the browser persists the returned source tag separately through BE-28.
Done when: required role/scope, stale-save and reverse-reference rules hold, parent/child create rolls back together, lost POST responses lead to scoped read/inspection rather than blind retries or identity reuse, and error details never reveal another tenant. No field patches, generic bulk import or automatic conflict merge.
Verify: focused API CRUD/atomicity/refusal/role/race tests on a disposable/local stack, `pnpm backend:check`, `pnpm contracts:generate`, both error-helper checks and `pnpm plan:check`.
Verified 2026-12-17. Both organization and project APIs support creating one or two variables atomically, revision-checked replacement and guarded deletion. Returned client keys map to the new entities in request order. The explicit draft-save test checks unchanged form data before saving, usage after saving, and retained copies after editing and deleting the source. OpenAPI and client regeneration was repeatable. The two client typechecks and error tests passed. See the [write review](../docs/plan/library/write-review.md). No hosted changes.

### BE-30 — Scoped reference templates and atomic form creation
Status: doing (backend implemented; the web templates integrated and merged with it in PR #79; approved Universal content pending) · Post-pilot · Size L · Depends: BE-29, BE-28, DB-24 · Blocks: WEB-68, WEB-69, WEB-70
Read first: `LIBRARY.md` template expansion and route replacement; `../docs/plan/library/contract.md`; existing `routers/form_templates.py`, `form_schemas.py` and `services/forms.py`; the form schema readiness check in `queries/forms.py`; WEB-70 handoff.
Do: add scoped template list/detail and organization create/replace/delete; wire template blockers into variable usage/errors. Extend existing create-form body with the exclusive template_id alternative, expand current variables in exact reference order under library locks, tag copies and insert the independent draft atomically. Remove global GET /v1/form-templates and copied-definition responses/models. Remove the whole-definition template schema check from API readiness when DB-24 replaces that table shape. Regenerate both client declarations, without a compatibility alias.
Done when: every approved template lists/previews/creates correctly; edits affect the next draft only; invalid order/closure/columns/scope and stale template saves refuse; simultaneous edits produce one coherent copy; old route is absent and WEB-70 has the replacement contract.
Verify: template CRUD/expansion/role and two-session API tests, existing form regressions, `pnpm backend:check`, `pnpm contracts:generate` twice with no drift and both client type/error-helper checks; `pnpm plan:check`.

Implemented 2026-12-19: scoped list/detail, organization revision-checked writes, named template blockers, and one transactional form-create path that expands the current ordered references and stamps schema-3 source tags. The global copied-definition endpoint is removed. The existing definition-based create remains available for Blank. See [frontend handoff](../docs/plan/library/reference-template-frontend.md).
Verified on a fresh disposable PostgreSQL 17/PostGIS chain: all 1,292 backend tests passed, including template CRUD, scope, source-tagged expansion, named blockers, stale saves, migration refusal, readiness and two-session races. Backend static checks and both generated client typechecks passed.
