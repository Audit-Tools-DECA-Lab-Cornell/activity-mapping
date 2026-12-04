from typing import Final

from sqlalchemy import text

from fieldmaps_api.domain.form_definition import FORM_SCHEMA_VERSION

#: Every form with its versions, newest first. RLS leaves drafts to the project's managers.
FORMS: Final = text("""
SELECT json_build_object('form_id', f.id, 'code', f.code, 'name', f.name,
  'created_at', f.created_at,
  'versions', coalesce((SELECT json_agg(json_build_object(
      'version_id', v.id, 'code', v.code, 'version', v.version, 'state', v.state,
      'revision', v.revision, 'title', v.definition ->> 'title',
      'question_count', CASE WHEN jsonb_typeof(v.definition -> 'questions') = 'array'
        THEN jsonb_array_length(v.definition -> 'questions') ELSE 0 END,
      'created_at', v.created_at, 'published_at', v.published_at) ORDER BY v.version DESC)
    FROM fieldmaps.form_versions v WHERE v.form_id = f.id), '[]'::json))::text
FROM fieldmaps.forms f WHERE f.project_id = :project ORDER BY f.name, f.id
""")

VERSION: Final = text("""
SELECT json_build_object(
  'version_id', v.id, 'code', v.code, 'version', v.version, 'state', v.state,
  'revision', v.revision, 'title', v.definition ->> 'title',
  'question_count', CASE WHEN jsonb_typeof(v.definition -> 'questions') = 'array'
    THEN jsonb_array_length(v.definition -> 'questions') ELSE 0 END,
  'created_at', v.created_at, 'published_at', v.published_at,
  'schema_version', v.schema_version, 'form_id', f.id, 'form_code', f.code,
  'form_name', f.name, 'definition', v.definition)::text
FROM fieldmaps.form_versions v JOIN fieldmaps.forms f ON f.id = v.form_id
WHERE v.project_id = :project AND v.code = :code
""")

FORM: Final = text("""
SELECT json_build_object('id', f.id, 'code', f.code, 'organization_id', f.organization_id)::text
FROM fieldmaps.forms f WHERE f.project_id = :project AND f.code = :code
""")

LATEST_DEFINITION: Final = text("""
SELECT json_build_object('schema_version',v.schema_version,'definition',v.definition)::text
FROM fieldmaps.form_versions v
WHERE v.form_id = :form ORDER BY v.version DESC LIMIT 1
""")

NEXT_VERSION: Final = text("""
SELECT coalesce(max(version), 0) + 1 FROM fieldmaps.form_versions WHERE form_id = :form
""")

CREATE_FORM: Final = text("""
INSERT INTO fieldmaps.forms (id, organization_id, project_id, code, name, created_by)
VALUES (:id, :organization, :project, :code, :name, fieldmaps.request_user_id())
""")

CREATE_DRAFT: Final = text("""
INSERT INTO fieldmaps.form_versions
  (id, organization_id, project_id, form_id, version, code, definition, schema_version,
   state, created_by)
VALUES (:id, :organization, :project, :form, :version, :code, CAST(:definition AS jsonb),
  :schema_version, 'draft', fieldmaps.request_user_id())
""")

UPDATE_DRAFT: Final = text("""
UPDATE fieldmaps.form_versions
SET definition = CAST(:definition AS jsonb), schema_version = :schema_version
WHERE project_id = :project AND code = :code AND state = 'draft'
  AND id = :version_id AND revision = :revision
RETURNING id
""")

DISCARD_DRAFT: Final = text("""
DELETE FROM fieldmaps.form_versions
WHERE project_id = :project AND code = :code AND state = 'draft'
  AND id = :version_id AND revision = :revision
RETURNING id
""")

PUBLISH: Final = text("SELECT fieldmaps_private.publish_form_version(:project, :id, :revision)")
RETIRE: Final = text("SELECT fieldmaps_private.retire_form_version(:project, :id)")

FORM_SCHEMA_READY: Final = """
(SELECT count(*) = 2
 FROM pg_catalog.pg_attrdef d
 JOIN pg_catalog.pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
 WHERE d.adrelid IN (
   to_regclass('fieldmaps.form_versions'), to_regclass('fieldmaps.form_templates'))
   AND a.attname='schema_version'
   AND pg_catalog.pg_get_expr(d.adbin,d.adrelid)=:form_schema_default)
"""

FORM_SCHEMA_DEFAULT: Final = str(FORM_SCHEMA_VERSION)
SCHEMA_READY: Final = text(f"SELECT {FORM_SCHEMA_READY}").bindparams(
    form_schema_default=FORM_SCHEMA_DEFAULT
)

#: Whether the caller manages anything: an owner or admin of an organization, or a manager of a
#: project. A template list belongs to no organization, so this is its role check; the role
#: functions apply the same rules as the project routes.
MANAGES_ANYTHING: Final = text("""
SELECT EXISTS (SELECT FROM fieldmaps.organizations o
    WHERE fieldmaps_private.has_org_role(o.id, ARRAY['owner','admin']))
  OR EXISTS (SELECT FROM fieldmaps.projects p
    WHERE fieldmaps_private.has_project_role(p.id, ARRAY['manager']))
""")

TEMPLATES: Final = text("""
SELECT json_build_object('code', t.code, 'title', t.title, 'summary', t.summary,
  'schema_version', t.schema_version, 'definition', t.definition)::text
FROM fieldmaps.form_templates t ORDER BY t.title, t.code
""")
