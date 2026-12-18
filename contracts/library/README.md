# Variable library contracts

The [wire contract](../../docs/plan/library/contract.md) owns scope, UUID identity,
usage counting, ETags, bodies and error semantics. `backend/src/fieldmaps_api/library_schemas.py`
contains bounded wire types. Read and variable write routes expose their models through generated OpenAPI;
there are no placeholder routes for reference templates.

`reference.cases.json` has hand-authored scope, closure, order, collision and copy
expectations for future picker/write implementations. Its short IDs are symbolic case
identities, not UUID wire examples. CON-08 checks case integrity and model boundaries;
algorithm conformance belongs to the implementation of those algorithms. No source-tag
acceptance or form-schema change is introduced here.

Project and organization routes support POST with one or two `VariableCreate`
items, whole-setting PUT and guarded DELETE. The request uses `LibrarySettings-Input`
and returned entities use `LibrarySettings-Output`. Both preserve the canonical camelCase
settings. PUT and DELETE use a single If-Match value from the loaded variable.

The shared error union includes `library_invalid`, `library_code_conflict`,
`library_dependency_conflict` and `library_in_use`. Web clients can read validated
`ApiError.libraryIssues`, `libraryCodeConflict` and `libraryBlockers`.
The templates array remains empty until DB-24.
