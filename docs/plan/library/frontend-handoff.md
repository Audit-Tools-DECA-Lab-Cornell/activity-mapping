# Dependent picker and source tracking frontend handoff

Local branch: `library-dependent-picking`, based on master `ef122b1`. Build on this branch so the picker rules and provenance are retained.

## Implemented

`web/src/features/library/pick.ts` exports `pickVariables(draftContext(raw), variables, byId, saveProblem)` for atomic multi-selection. Success returns `raw` and `questions` in final form order. The single-variable wrapper also returns the requested `question`. Missing ancestors are included once; tagged parents use their actual IDs and keep their snapshots. Refusals have `kind` and user-readable `reason`. Recompute at Add to stamp the actual copy time. Never normalize columns before collision checks or infer identity from a code.

The current dialog displays parent additions and a counted button. The editor selects the first inserted question. Source tags persist in schema 3. `updateQuestion` and `renameQuestion` mark edited copies; reverting wording keeps the marker. Reordering alone does not. Question settings display the saved source level/code and edited state without a library fetch.

## Claude's frontend scope

1. Complete WEB-65 using LIBRARY-UI.md section 5.1: replace the modal with the desktop panel and narrow-screen sheet, add multi-select rows, level chips, group headings and the counted footer. Use the existing pure picker for the whole selection, including shared ancestors. Keep cancellation and focus return working.
2. Complete source presentation in section 5.2: resolve source UUIDs through the scoped library read, link only resolvable sources, distinguish failed reads from deleted sources, and retain saved labels when unavailable. Add source metadata to question details without changing stored identity.
3. Present existing API `used_in_forms` counts after saving tagged questions. Counts represent saved forms, not unsaved local selections. Refresh through real scoped reads.
4. Test desktop 1440/1024 and phone 390, Day/Dusk, keyboard focus and axe. Cover two selected children sharing a parent, edited parent missing an option, renamed parent, duplicate column, cancel, save/reload and source deletion. Preserve existing concurrent-save and lost-reply protections.

## Boundaries and validation

Variable CRUD / Save to library still require BE-29 and WEB-63. Reference template authoring remains a separate phase; do not simulate either with local state. No database migration is needed for this change. Do not push, merge, deploy, or alter production controls without authorization.

Local validation: web typecheck and lint; 714 unit tests pass, including rendered source-label/edit interaction and JSON/schema round trips. The existing browser picker spec was updated for schema-3 tags and selectable dependent variables, but was not executed in this task. Local-stack browser acceptance remains outstanding; it requires a separately authorized credential setup under the repository secret-file rule.
