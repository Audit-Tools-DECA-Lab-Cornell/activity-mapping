# Reference template frontend handoff

Implement WEB-68, WEB-69 and WEB-70, including the template-consumer part of WEB-56. Work from the latest integrated backend and variable-authoring work. The reference-template source is local as of December 19, 2026. Production is still on the previous release. Coordinate local database migration and API restart with the backend owner before browser integration testing.

Read [the wire contract](contract.md), [the UI design](../../../web/LIBRARY-UI.md) sections 2.1 and 6, [web plan](../../../web/PLAN.md), and generated `web/src/lib/api/schema.d.ts`. Follow Contour, existing role gates, server actions, source links, library read and picker models.

## API

- `GET /v1/projects/{project_id}/library/templates` and `GET /v1/orgs/{org_id}/library/templates` return `TemplateSummary[]`.
- `GET .../templates/{template_id}` returns `Template` and a strong ETag. It adds ordered `variable_ids`, `created_at` and `updated_at` to the summary. Summary has `id`, `level`, `organization_id`, `name`, `description`, `round`, `variable_count`, `revision` and `etag`. Resolve IDs from the appropriate variable library read.
- Organization owners/admins can `POST /v1/orgs/{org_id}/library/templates` (201) and `PUT /v1/orgs/{org_id}/library/templates/{template_id}` (200) with `{name,description,round,variable_ids}`. Name 1–200, description 0–1000, 1–300 distinct UUIDs. Round is `standard` or `inventory`. PUT and DELETE require exactly one strong `If-Match` from the loaded entity. DELETE returns 204 with no body. Organization templates are editable only here.
- Project managers start a form using `POST /v1/projects/{project_id}/forms` with `{code,name,template_id}` and optional `schema_version:3`; response is the usual 201 `FormVersionDetail`. Blank sends the existing valid initial `definition`. Exactly one source is permitted. The server expands current variable settings, preserving list order and workbook columns, and records source tags in the independent draft.
- All library reads are scoped, private and no-store, with no query parameters. Handle `library_invalid` (422, `issues` with typed kinds and paths), `library_dependency_conflict` (409, named variables/templates/issues), `library_in_use` (409, named blockers), `revision_conflict` (412), `precondition_required` (428), 401/403/404 and 413. Keep unsaved edits on refusal. Reload before retrying a stale save. A variable's usage now contains real template links.

## Web flows

1. Add the Form templates view on project and organization Library pages. Display name, Round (Behaviour / Inventory and Conditions), item count and level. Read-only detail shows the ordered references, current labels/settings and preview. Owners/admins get New template and edit/delete for Organization templates. Project managers get Start a form from this; project viewers can browse and preview.
2. Implement the organization template editor with the existing library panel restricted to Universal and the current Organization. Reuse dependency and collision logic, keeping the manager's explicit sequence. Add missing parents before children, deduplicate shared parents, refuse invalid reorder/removal, conflicting columns, multiple observer roles and unavailable references. Provide preview, save and cancel. No ad-hoc questions inside a recipe. Link to variable authoring where appropriate.
3. Preview with a fresh scoped library read. Rebase UUID references to current export columns for display only. Template edits and variable updates affect future copies, while saved form versions retain their snapshots. A variable edit can leave the template ETag unchanged.
4. Replace the bundled Behaviour mapping and Zone inventory options in `features/forms/NewFormDialog.tsx`, `templates.ts`, `starter.ts` and the Forms page/action with real scoped templates grouped by round and level, plus Blank. Starting from a template sends only its ID and form metadata; open the returned draft. The global `GET /v1/form-templates` route is removed. Use the existing permission gates and honest loading/error/empty states.
5. Update variable usage and deletion/edit refusal presentation to link and name affected templates. Preserve the existing library-variable authoring and source-tag behavior.

## Acceptance

The Universal catalog currently has ten approved variables. None of Janet's seven full recipe sequences is approved and available in full, so the Universal templates list may be empty. Do not seed shortened recipes or invent research content. For tests, use fictional organization templates and variables on the local/disposable stack.

Cover role matrix, read and write ETags, stale saves, ordered list preservation, dependency closure and shared parents, dynamic rules, duplicate columns, unavailable/project/site variables, named template blockers, empty catalog and Blank, and start-from-template before/after a variable edit (first form unchanged, second current). Run unit tests, typecheck, lint, plan:check, and browser specs for templates/forms/library including 1440, 1024 or 768, and 390, Day/Dusk, keyboard and axe. Keep the collector's existing schema-3 support; no mobile screens or collector changes are needed.

Keep Render, Vercel and Supabase automatic deployment disabled. Do not apply the hosted migration, merge or deploy. A release must coordinate the database, API and web replacement together.
