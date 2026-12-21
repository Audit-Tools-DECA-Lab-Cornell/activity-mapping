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

Variable CRUD / Save to library still require BE-29 and WEB-63. Reference template authoring remains a separate phase; do not simulate either with local state. No database migration is needed for this change. Do not push, merge, deploy, or alter production controls without authorization.

## Delivered on `claude/library-picker-ui` (2026-12-12, not merged)

The panel, source links and saved usage counts are implemented locally. Test results are in `web/PLAN.md` under WEB-65 and WEB-66.

- **Panel (WEB-65).** `LibraryPanel.tsx` replaces `AddFromLibraryDialog.tsx`: beside the questions from 1024 px, a full-height sheet below. `panel.ts` holds the row states and the clash and footer sentences, and calls `pickVariables` for the whole selection. To word its sentences, a `Refusal` from `pick.ts` now carries the variable it concerns (`subject`), the question that holds the column or role (`owner`, `ownerVariable`), and the parent and answer a display rule needs. The reason strings are unchanged.
- **Source line (5.2).** `SourceDetails.tsx` in Question settings resolves the tag by UUID through `useEditorLibrary`, the editor's single read via `readEditorLibraryAction`, which checks the role before reading. It shows four states: linked; "no longer in the library" with no link; "Couldn't check the library" with Try again; and checking. The link opens the variable's row on the Library page until WEB-63 adds a variable page.
- **Usage.** `used_in_forms` appears in the source line, the panel's details and a "Used in" column on both Library pages. It counts saved forms only. The editor reads the library again after a save that adds or removes a tagged copy.
- **Tests.** Unit: `library-panel`, `library-panel-view`, `library-source`, `library-editor-read` (the shared read) and their fixtures; `forms-concurrency` and `forms-lost-reply` mock the new modules. Browser: `e2e/specimen/library-panel.specimen.ts`, on the dev-only `/dev/library-panel` page with made-up rows, passed at 1440, 1024 and 390 with axe in Day and Dusk.

A refreshed library can lose a ticked variable. Add stays blocked until the manager clears unavailable selections. Other ticks stay selected. Short windows allow the panel to scroll while keeping the variables list usable.

Local verification on 2026-12-15 covered 788 unit tests, 11 applicable specimen checks and 56 library browser cases against the local stack. All six form regression cases passed, including the two delivery checks run separately with the zone fixture. The local panel review was independent of the interrupted review workflow.

## Remaining work

- Hosted acceptance.
- Save to library and variable CRUD (BE-29, WEB-63).
- Reference templates.

## Variable page, delete and prepared authoring (2026-12-21, branch, not merged)

Status and evidence are in `web/PLAN.md` under WEB-63, WEB-66 and WEB-67. This follows `variable-authoring-handoff.md`.

- **Variable page (WEB-63).** `VariablePage` reads the scoped variable detail (with its ETag), its usage and the scope's library, after the page's gate. Library rows and source lines open it; `?variable=` redirects to it, so earlier links still land on the variable.
- **Delete.** `features/library/write.ts` calls `deleteProjectLibraryVariable` / `deleteOrgLibraryVariable` with the loaded ETag as `If-Match`; `deleteVariableAction` checks the role first and maps each answer. `refusals.ts` turns `ApiError`'s library fields into one refusal type and never treats a missing or empty blocker list as permission. Verified against PR #75's API with its migrations on the local stack.
- **Prepared, not on a route.** `authoring.ts`, `VariableEditor`, `save-to-library.ts` and `SaveToLibraryDialog` build the contract's create and replace bodies and word the refusals. They appear only on the dev-only `/dev/variable-editor` with made-up answers. To wire them: add create and replace Server Actions beside `deleteVariableAction` (same role checks; replace sends `If-Match`; no automatic retry; after an ambiguous create, reread and let the manager inspect before adopting), render `VariableEditor` on New variable and on the variable page for `can_edit`, and add Save to library to Question settings for managers with `levelChoices`.
