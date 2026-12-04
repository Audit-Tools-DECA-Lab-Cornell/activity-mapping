-- Capture under a privileged, read-only session with visibility into both tables.
-- Keep the original text representation returned by Postgres for exact hashing.
SELECT coalesce(jsonb_agg(to_jsonb(stored) ORDER BY kind, id), '[]'::jsonb)
FROM (
  SELECT 'form' AS kind, id::text, schema_version, definition::text AS definition_text
  FROM fieldmaps.form_versions
  UNION ALL
  SELECT 'template', code, schema_version, definition::text
  FROM fieldmaps.form_templates
) stored;
