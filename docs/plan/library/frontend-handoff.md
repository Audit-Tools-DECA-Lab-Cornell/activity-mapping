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

## Delivered in PR #74 (built 2026-12-12, merged 2026-12-16)

The panel, source links and saved usage counts are on master. Test results are in `web/PLAN.md` under WEB-65 and WEB-66.

- **Panel (WEB-65).** `LibraryPanel.tsx` replaces `AddFromLibraryDialog.tsx`: beside the questions from 1024 px, a full-height sheet below. `panel.ts` holds the row states and the clash and footer sentences, and calls `pickVariables` for the whole selection. To word its sentences, a `Refusal` from `pick.ts` now carries the variable it concerns (`subject`), the question that holds the column or role (`owner`, `ownerVariable`), and the parent and answer a display rule needs. The reason strings are unchanged.
- **Source line (5.2).** `SourceDetails.tsx` in Question settings resolves the tag by UUID through `useEditorLibrary`, the editor's single read via `readEditorLibraryAction`, which checks the role before reading. It shows four states: linked; "no longer in the library" with no link; "Couldn't check the library" with Try again; and "Checking the library…". The link opens the variable's row on the Library page until WEB-63 adds a variable page.
- **Usage.** `used_in_forms` appears in the source line, the panel's details and a "Used in" column on both Library pages. It counts saved forms only; for a viewer, who reads only published and retired versions, it says "forms you can open". The editor reads the library again after a save that adds or removes a tagged copy.
- **Tests.** Unit: `library-panel`, `library-panel-view`, `library-source`, `library-editor-read` (the shared read) and their fixtures; `forms-concurrency` and `forms-lost-reply` mock the new modules. Browser: `e2e/specimen/library-panel.specimen.ts`, on the dev-only `/dev/library-panel` page with made-up rows, passed at 1440, 1024 and 390 with axe in Day and Dusk. Local stack: `e2e/library-picker.spec.ts` and `e2e/library.spec.ts`.

A refreshed library can lose a ticked variable. Add stays blocked until the manager clears unavailable selections. Other ticks stay selected. Short windows allow the panel to scroll while keeping the variables list usable.

Local verification on 2026-12-15 covered 788 unit tests, 11 applicable specimen checks and 56 library browser cases against the local stack. All six form regression cases passed, including the two delivery checks run separately with the zone fixture. The local panel review was independent of the interrupted review workflow.

## Remaining work

- Hosted acceptance.
- Merge the reference template work described below.

## Variable page and authoring (2026-12-23, merged as PR #76 and PR #78)

Status and evidence are in `web/PLAN.md` under WEB-63, WEB-66 and WEB-67. This follows `variable-authoring-handoff.md`.

- **Variable page, delete (WEB-63, PR #76).** `VariablePage` reads the scoped variable detail (with its ETag), its usage and the scope's library, after the page's gate. Library rows and source lines open it; `?variable=` redirects to it. `deleteVariableAction` sends the generated delete with the loaded ETag after a role check; `refusals.ts` turns `ApiError`'s library fields into one refusal type and never treats a missing or empty blocker list as permission.
- **Create and edit (WEB-63).** `createVariablesAction` and `replaceVariableAction` call the generated create and replace routes (`write.ts`), each after the same role checks. New variable asks for the level first and opens the variable's page once saved; the page's editor saves the whole variable with the ETag it holds. Neither retries on its own: an unanswered create is checked by reading the library and offered for inspection, an unanswered save by reading the variable.
- **Save to library (WEB-66).** `SaveToLibraryEntry` in Question settings, for managers on editable drafts and questions that are not library copies. Tags are stored by the draft's next ordinary save.
- **Late and lost answers (PR #77).** `confirm-save.ts` settles an unanswered change by reading it back; `lib/useHere.ts` keeps an answer from moving a person who has left; `save-to-library.ts` keeps an unconfirmed save with its question. Keep these requests out of `useTransition`: an async transition holds every navigation until the request is answered.
- **Not done.** WEB-67's end-to-end flows (the first needs reference templates, WEB-68 to WEB-70), and hosted checks.

## Form templates (2026-12-23, merged in PR #79)

Status and evidence are in `web/PLAN.md` under WEB-56 and WEB-68 to WEB-70. This follows `reference-template-frontend.md`, on BE-30 and DB-24 (branch `library-variable-writes`).

- **Reads and writes.** `read.ts` adds `readTemplates` and `readTemplate` (strong ETag from the header); `write.ts` adds `createTemplate`, `replaceTemplate` and `deleteTemplate` over the generated routes. `template-actions.ts` checks the role first (owners and admins write, from the organization only), maps 412/428 to stale, 404 to gone and `library_invalid` to the positions refused, and reports a lost answer as unconfirmed for the screen to read back (`checkTemplateAction`, `listTemplatesAction`). Nothing retries.
- **Rules.** `template.ts` holds the schemas, the list order and groups, the addresses, `templateCopies` (a form started now, for display and rules only), `appendPicked`, `moveInTemplate` (the question list's own check), `removeFromTemplate`, `templateProblems` (the API's list rules) and the refusal sentences. The library panel takes `target="template"`: the organization's library, template wording, and no round kept from the content (`draftContext(raw, { keepsRound: false })`).
- **Screens.** Library ink tabs; `TemplatesScreen` on both Library pages; `TemplateScreen` read-only (a new project route); `TemplateEditor` for Organization templates, with preview after a fresh library read; `DeleteTemplateDialog`. Variable usage, the edit note, save refusals and the delete dialog link each template they name.
- **New form.** `NewFormDialog` lists the scoped templates by round and level plus Blank; `createFormAction` sends `template_id` with the code and name only, or the blank first draft. `features/forms/templates.ts` and the bundled starters are gone.
- **Not done.** Universal templates (DB-24's approved recipes), the canonical-format part of WEB-56, and hosted checks.
