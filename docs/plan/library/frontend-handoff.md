# Dependent picker and source tracking frontend handoff

The panel builds on the picker rules and source tracking from PR #73.

## Implemented

`web/src/features/library/pick.ts` exports `pickVariables(draftContext(raw), variables, byId, saveProblem)` for atomic multi-selection. Success returns `raw` and `questions` in final form order. The single-variable wrapper also returns the requested `question`. Missing ancestors are included once; tagged parents use their actual IDs and keep their snapshots. Refusals have `kind` and user-readable `reason`. Recompute at Add to stamp the actual copy time. Never normalize columns before collision checks or infer identity from a code.

The panel displays parent additions and a counted button. The editor selects the first inserted question. Source tags persist in schema 3. `updateQuestion` and `renameQuestion` mark edited copies; reverting wording keeps the marker. Reordering alone does not. Question settings display the saved source level/code and edited state without a library fetch.

## Frontend scope

1. Complete WEB-65 using LIBRARY-UI.md section 5.1: replace the modal with the desktop panel and narrow-screen sheet, add multi-select rows, level chips, group headings and the counted footer. Use the existing pure picker for the whole selection, including shared ancestors. Keep cancellation and focus return working.
2. Complete source presentation in section 5.2: resolve source UUIDs through the scoped library read, link only resolvable sources, distinguish failed reads from deleted sources, and retain saved labels when unavailable. Add source metadata to question details without changing stored identity.
3. Present existing API `used_in_forms` counts after saving tagged questions. Counts represent saved forms, not unsaved local selections. Refresh through real scoped reads.
4. Test desktop 1440/1024 and phone 390, Day/Dusk, keyboard focus and axe. Cover two selected children sharing a parent, edited parent missing an option, renamed parent, duplicate column, cancel, save/reload and source deletion. Preserve existing concurrent-save and lost-reply protections.

## Boundaries and validation

Variable CRUD and Save to library were outside that change; they are covered under "Variable authoring" below. Reference template authoring remains a separate phase; do not simulate either with local state. No database migration is needed for this change. Do not push, merge, deploy, or alter production controls without authorization.

## Delivered in PR #74 (built 2026-12-12, merged 2026-12-16)

The panel, source links and saved usage counts are on master. Test results are in `web/PLAN.md` under WEB-65 and WEB-66.

- **Panel (WEB-65).** `LibraryPanel.tsx` replaces `AddFromLibraryDialog.tsx`: beside the questions from 1024 px, a full-height sheet below. `panel.ts` holds the row states and the clash and footer sentences, and calls `pickVariables` for the whole selection. To word its sentences, a `Refusal` from `pick.ts` now carries the variable it concerns (`subject`), the question that holds the column or role (`owner`, `ownerVariable`), and the parent and answer a display rule needs. The reason strings are unchanged.
- **Source line (5.2).** `SourceDetails.tsx` in Question settings resolves the tag by UUID through `useEditorLibrary`, the editor's single read via `readEditorLibraryAction`, which checks the role before reading. It shows four states: linked; "no longer in the library" with no link; "Couldn't check the library" with Try again; and "Checking the library…". The link opens the variable's own page (WEB-63).
- **Usage.** `used_in_forms` appears in the source line, the panel's details and a "Used in" column on both Library pages. It counts saved forms only; for a viewer, who reads only published and retired versions, it says "forms you can open". The editor reads the library again after a save that adds or removes a tagged copy.
- **Tests.** Unit: `library-panel`, `library-panel-view`, `library-source`, `library-editor-read` (the shared read) and their fixtures; `forms-concurrency` and `forms-lost-reply` mock the new modules. Browser: `e2e/specimen/library-panel.specimen.ts`, on the dev-only `/dev/library-panel` page with made-up rows, passed at 1440, 1024 and 390 with axe in Day and Dusk. Local stack: `e2e/library-picker.spec.ts` and `e2e/library.spec.ts`.

A refreshed library can lose a ticked variable. Add stays blocked until the manager clears unavailable selections. Other ticks stay selected. Short windows allow the panel to scroll while keeping the variables list usable.

Local verification on 2026-12-15 covered 788 unit tests, 11 applicable specimen checks and 56 library browser cases against the local stack. All six form regression cases passed, including the two delivery checks run separately with the zone fixture. The local panel review was independent of the interrupted review workflow.

## Variable authoring (built 2026-12-21, not merged)

WEB-63 and WEB-66, on the BE-29 contract. Test results are in `web/PLAN.md` under both tasks.

- **Variable page.** `VariableScreen.tsx` holds the edit and new pages for a project's and the organization's Library, with `VariableSettings.tsx`, `VariableUsagePanel.tsx` and `DeleteVariableDialog.tsx`. `levels.ts` says which level may name which; `settings.ts` builds the settings the API accepts.
- **Refusals and lost replies.** `write-result.ts` turns every answer into the library's wording. A change is sent once. After a lost reply the page reads the variable again and says what it finds.
- **Save to library.** `SaveToLibraryDialog.tsx` in Question settings, planned by `save-plan.ts`. The new tag is stored by the next draft save.

## Remaining work

- Hosted acceptance.
- Reference templates (WEB-68 to WEB-70), including template names in a variable's usage and in refusals. A delete refused only because of a template says that other variables use it, until then.
