# Schema 3 form cutover

The source-tag release advances the form schema from 2 to 3. The migration
changes the metadata and defaults on form versions and whole-definition
templates. Their stored JSON, IDs, revisions and existing record and package
bindings are preserved. Free-text provenance remains in `source`.

1. Confirm the authorized target, reviewed migration history through
   `20261114134000`, backup and coordinated maintenance window. Rehearse the
   migration and matching API, web and collector release on disposable storage.
   Pause affected writers before capturing the snapshot and keep them paused
   through readiness and smoke checks.
2. Use an authorized database owner connection with visibility into every form
   version and every whole-definition template. In a read-only transaction
   with `row_security=off`, run [form-schema3-snapshot.sql](../form-schema3-snapshot.sql)
   and save its single JSON value verbatim as a private `snapshot.json`. Raw
   `definition_text` is the stored JSONB rendered by PostgreSQL and must remain
   byte-for-byte as captured.
3. In the repository root, use the locked backend runtime to validate the
   snapshot and build the transaction. Keep both files outside the repository.

   ```sh
   umask 077
   pnpm --silent db:forms:prepare-schema3 < "$DECAMARK_SCHEMA3_DIR/snapshot.json" > "$DECAMARK_SCHEMA3_DIR/apply.sql"
   ```

   A successful preparation checks every raw JSON object and array for the
   reserved `librarySource` key, then validates every remaining definition
   with the historical canonical definition model. A refusal reports the
   affected form ID or template code and JSON Pointer path. Resolve each case
   with the data owner under the product's preservation policy. Capture a
   fresh snapshot after any approved data change.
4. Review the generated SQL, confirm it names migration
   `20261204015429_form_schema3.sql`, and apply it only in the approved window
   through the confirmed privileged connection with stop-on-error enabled.
   Under table locks, the transaction rechecks the complete row identities,
   schema versions, definition fingerprints and raw reserved-key paths. It
   restores the publication trigger and records the exact migration source
   in Supabase history in the same transaction. A stale proof requires a new
   snapshot and preparation.
5. Activate matching schema 3 runtimes and verify readiness, form create,
   save, publish and detail, template and package-bound reads, and a
   collector download, resumed draft, upload and exact replay. Confirm that
   older clients show their update action. Reopen writers after checks pass.
   If the transaction fails, retain the schema 2 release. After commit,
   repair forward with the matching schema 3 components.

The committed migration can also apply during a fresh canonical reset using
the exact DB-20 seed definition fingerprints. Use the prepared transaction for
existing installations. Hosted release is a separate authorization.
