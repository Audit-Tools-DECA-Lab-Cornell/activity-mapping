CREATE TABLE fieldmaps.project_form_sets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES fieldmaps.projects(id) ON DELETE CASCADE,
    source_version_id uuid NOT NULL,
    source_version text NOT NULL,
    source_revision bigint NOT NULL CHECK (source_revision > 0),
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    definition jsonb NOT NULL CHECK (
        jsonb_typeof(definition) = 'object'
        AND jsonb_typeof(definition -> 'questions') IS NOT DISTINCT FROM 'array'
    ),
    schema_version integer NOT NULL CHECK (schema_version > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, source_version_id, source_revision)
);

ALTER TABLE fieldmaps.project_form_sets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fieldmaps.project_form_sets FROM PUBLIC, anon, authenticated, service_role, fieldmaps_api;
GRANT SELECT, INSERT ON fieldmaps.project_form_sets TO fieldmaps_api;

CREATE POLICY manager_reads_project_form_sets ON fieldmaps.project_form_sets
    FOR SELECT TO fieldmaps_api USING (fieldmaps_private.has_project_role(project_id, ARRAY['manager']));
CREATE POLICY manager_saves_project_form_sets ON fieldmaps.project_form_sets
    FOR INSERT TO fieldmaps_api WITH CHECK (fieldmaps_private.has_project_role(project_id, ARRAY['manager']));
