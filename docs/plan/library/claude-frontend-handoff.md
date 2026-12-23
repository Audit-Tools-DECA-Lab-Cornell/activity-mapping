# Claude handoff for the variable library frontend

Copy the prompt below into a fresh Claude Code chat.

---

Implement the first usable variable library in [Activity Mapper](https://github.com/Audit-Tools-DECA-Lab-Cornell/deca-mark). The owner approved releasing browsing first and the limited copy into a schema 2 form draft described below. Start from the current `master`, at least commit `c69873c`, and preserve unrelated changes. Prior chat context is unnecessary.

Read `AGENTS.md`, `web/AGENTS.md`, `web/PLAN.md` around WEB-61 and WEB-62, `web/LIBRARY-UI.md` sections 2.1, 3, 4 and 5, `docs/plan/library/contract.md`, and `DESIGN.md`. If WEB-73 or OPS-21 does not exist in your checkout, this prompt supplies the approved scope and release order. Reuse the existing Contour components, auth and API client patterns. Leave secrets and `.env*` files alone.

WEB-61 and BE-27 are on `master`. Both catalog pages currently render `LibraryNotYet`. The generated types already describe the scoped reads below. The form editor already saves with revision ETags and supports schema 2. A saved map can receive a published form later under Forms → Maps awaiting a form.

## First deliverable, WEB-62

- Wire the project and organization Library pages to `GET /v1/projects/{project_id}/library/variables` and `GET /v1/orgs/{org_id}/library/variables`. Use their existing gates and enforce the read decision before issuing the API request. Managers and viewers can browse their project. Only owners/admins can browse the organization. Use the normal server-side API client with its signed-in caller and typed errors.
- Share one catalog implementation. Use one catalog request per scope. Show code, name, group, format, level/site, and read-only details with data column, options and other settings. Use the complete response for in-browser filtering/search and preserve filters in the URL. Keep same-code alternatives distinct by UUID. Show empty sites, a Universal lock, and distinct loading, genuine empty and retryable failure states. No inert controls for variable editing or reference templates.
- If you show usage, label it as **tracked usage** in the current project or organization. The existing count covers forms with structured tags the caller can read. Deferring the usage column is acceptable for this first release.
- Verify project manager/viewer and organization owner/admin access, denied and direct-link access, Universal plus local-only synthetic tenant/site rows, the empty site, same-code alternatives, search/filter reload and a failed read. Run `pnpm web:check`, `pnpm --dir web test:unit`, `pnpm plan:check`, and a focused local library browser spec at 1440 and 390 with axe. Use Node 24 and pnpm 10.17.1. Report any check you cannot run. Hand off the browse revision independently for hosted acceptance.

## Second deliverable, WEB-73

- After the browse slice passes, add a manager-only **Add from library** entry in the existing draft editor. Reuse the scoped list and load it on first open. Keep the first picker to a single standalone variable. Explain why a row with `dependsOn` or `dynamicFrom` cannot be copied in this release.
- Copy wording, format, option codes, supported settings and the variable's free-text `source`. Use its data column for both the question ID and `exportColumn`, preserve its library code in `code`, and place it in its form section. Refuse collisions with any existing effective data column or question ID, including dynamic sets. Add only to the editor state and let the usual form save use the draft ETag. Verify save, reload and publish, and that a stale save preserves edits. Age1 and Age2 share `Child_AgeRange`. CARS1 and CARS2 share `CARS`. Refuse the second variable in each pair with the conflicting column named. Keep the existing form and map assignment workflows.
- The owner approved the temporary L3 exception. Schema 2 copies carry free-text provenance only. They do not count in tracked library usage or link back to the catalog. Never synthesize `librarySource` or infer library identity from repeated codes or columns. The later tagged picker can extend the same entry point.
- Run the web/unit/plan checks and focused local form and picker browser specs. Mark tasks complete only when their checks pass. Keep this work independently reviewable after WEB-62.

The hosted migration and ten approved starter variables are live. OPS-21 tracks the remaining signed-in release checks after WEB-62. Current local data is sufficient to start. Keep the two Reliability round exclusions and the 97 held workbook rows untouched. Defer variable writes, source-tag schema changes, reference templates, and type-ahead. Use the repository's existing Git authorization rules and report the exact changes and verification at handoff.
