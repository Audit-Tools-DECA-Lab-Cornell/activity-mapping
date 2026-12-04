-- For populated targets, validate every raw definition with the offline schema 3
-- preflight and apply the prepared transaction. The fallback is the exact
-- prevalidated inventory produced by a fresh canonical migration chain.
BEGIN;
SET LOCAL row_security = off;
LOCK TABLE fieldmaps.form_versions, fieldmaps.form_templates IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  proof jsonb;
  inventory jsonb;
  source_versions_valid boolean;
  reserved_key_locations text;
BEGIN
  IF (SELECT pg_get_expr(adbin, adrelid) FROM pg_attrdef d
      WHERE adrelid = 'fieldmaps.form_versions'::regclass
        AND adnum = (SELECT attnum FROM pg_attribute
          WHERE attrelid = d.adrelid AND attname = 'schema_version')) IS DISTINCT FROM '2'
    OR EXISTS (SELECT FROM pg_attrdef d
      WHERE adrelid = 'fieldmaps.form_templates'::regclass
        AND adnum = (SELECT attnum FROM pg_attribute
          WHERE attrelid = d.adrelid AND attname = 'schema_version')) THEN
    RAISE EXCEPTION 'Schema 3 requires schema 2 defaults';
  END IF;

  -- The raw scan also protects against a forged proof and diagnoses nested keys.
  -- Restrict expansion to candidates containing the key. Member paths use JSON Pointer.
  WITH RECURSIVE stored(kind, id, definition) AS (
    SELECT 'form', id::text, definition FROM fieldmaps.form_versions
    UNION ALL
    SELECT 'template', code, definition FROM fieldmaps.form_templates
  ), tree(kind, id, node, path, key) AS (
    SELECT kind, id, definition, ''::text, NULL::text FROM stored
    WHERE jsonb_path_exists(definition, 'lax $.**.librarySource')
    UNION ALL
    SELECT tree.kind, tree.id, child.node,
      tree.path || '/' || replace(replace(child.segment, '~', '~0'), '/', '~1'), child.key
    FROM tree
    CROSS JOIN LATERAL (
      SELECT key AS segment, value AS node, key
      FROM jsonb_each(CASE jsonb_typeof(tree.node) WHEN 'object' THEN tree.node ELSE '{}' END)
      UNION ALL
      SELECT (ordinality - 1)::text, value, NULL::text
      FROM jsonb_array_elements(
        CASE jsonb_typeof(tree.node) WHEN 'array' THEN tree.node ELSE '[]' END
      ) WITH ORDINALITY
    ) child
  )
  SELECT string_agg(format('%s %s: %s', kind, id, path), E'\n' ORDER BY kind, id, path)
  INTO reserved_key_locations FROM tree WHERE key = 'librarySource';
  IF reserved_key_locations IS NOT NULL THEN
    RAISE EXCEPTION 'Schema 3 preflight refused: reserved librarySource key'
      USING DETAIL = reserved_key_locations;
  END IF;

  SELECT coalesce(bool_and(schema_version = 2), true),
    coalesce(jsonb_agg(
      jsonb_build_object('kind', kind, 'id', id,
        'definition_sha256', encode(sha256(convert_to(definition::text, 'UTF8')), 'hex'))
      ORDER BY kind COLLATE "C", id COLLATE "C"), '[]'::jsonb)
  INTO source_versions_valid, inventory
  FROM (
    SELECT 'form' AS kind, id::text, definition, schema_version FROM fieldmaps.form_versions
    UNION ALL
    SELECT 'template', code, definition, schema_version FROM fieldmaps.form_templates
  ) stored;
  IF NOT source_versions_valid THEN
    RAISE EXCEPTION 'Every stored form and template must be at schema 2';
  END IF;

  proof := nullif(current_setting('fieldmaps.schema3_preflight', true), '')::jsonb;
  IF proof IS NULL THEN
    proof := '{
      "format": "decamark-schema3-preflight-1",
      "source_schema_version": 2,
      "rows": [
        {"kind": "form", "id": "10000000-0000-4000-8000-000000000104",
         "definition_sha256": "3e47599508560806d211dd89b2c2529fd2abd3b16d27f130d68ce6933cfb3336"},
        {"kind": "form", "id": "10000000-0000-4000-8000-000000000105",
         "definition_sha256": "ae1a191584e0e6ccc1d9a38b50fe45ea22f1ba7ff1b9cae03002d5ef2716fc4f"},
        {"kind": "template", "id": "behaviour-mapping",
         "definition_sha256": "020577de4b49b54fc04f56d028299f2e24f10570120191de2dd9240bb4331f36"},
        {"kind": "template", "id": "zone-inventory",
         "definition_sha256": "d0293227f7663f5ae86cb109d14d8843a86ac70664f8aebe4acd277f087e8805"}
      ]
    }'::jsonb;
  END IF;
  IF proof IS DISTINCT FROM jsonb_build_object('format', 'decamark-schema3-preflight-1',
      'source_schema_version', 2, 'rows', inventory) THEN
    RAISE EXCEPTION 'Schema 3 preflight is missing, stale or incomplete; validate every form and template';
  END IF;

  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'fieldmaps.form_versions'::regclass
      AND tgname = 'immutable_form_version' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'Expected enabled published-form immutability trigger is required';
  END IF;
END $$;

-- This transition is the sole exception to the publication guard. Only metadata advances.
ALTER TABLE fieldmaps.form_versions DISABLE TRIGGER immutable_form_version;
UPDATE fieldmaps.form_versions SET schema_version = 3 WHERE schema_version = 2;
ALTER TABLE fieldmaps.form_versions ENABLE TRIGGER immutable_form_version;
UPDATE fieldmaps.form_templates SET schema_version = 3 WHERE schema_version = 2;
ALTER TABLE fieldmaps.form_versions ALTER COLUMN schema_version SET DEFAULT 3;
ALTER TABLE fieldmaps.form_templates ALTER COLUMN schema_version SET DEFAULT 3;
COMMIT;
