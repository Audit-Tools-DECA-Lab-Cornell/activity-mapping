"""Scoped library operations; all queries run under the caller's existing RLS."""

from pathlib import Path
from typing import Final

from sqlalchemy import text

LIBRARY: Final = text(Path(__file__).with_suffix(".sql").read_text())
SCOPE: Final = """
(v.level='universal' OR (v.level='organization' AND v.organization_id=:org)
 OR (CAST(:project AS uuid) IS NOT NULL AND v.project_id=:project))
"""
VARIABLE: Final = text(
    """
SELECT (to_jsonb(v)-'group_name'||jsonb_build_object('group',v.group_name))::text
FROM fieldmaps.library_variables v WHERE v.id=:id AND """
    + SCOPE
)
USAGE: Final = text(
    """
WITH matched AS MATERIALIZED (
 SELECT v.id,v.form_id,v.code,v.version,v.state,v.definition->>'title' AS title
 FROM fieldmaps.form_versions v
 WHERE v.schema_version=3 AND v.organization_id=:org
 AND (CAST(:project AS uuid) IS NULL OR v.project_id=:project)
 AND EXISTS (SELECT FROM jsonb_array_elements(CASE
 WHEN jsonb_typeof(v.definition->'questions')='array'
   THEN v.definition->'questions' ELSE '[]'::jsonb END) q(value)
   WHERE q.value->'librarySource'->>'variableId'=CAST(CAST(:id AS uuid) AS text))
)
SELECT jsonb_build_object('forms',COALESCE((SELECT jsonb_agg(row ORDER BY row->>'form_id') FROM (
 SELECT jsonb_build_object('form_id',f.id,'form_code',f.code,'name',f.name,
   'project_id',p.id,'project_code',p.code,'organization_id',o.id,'organization_slug',o.slug,
   'versions',(SELECT jsonb_agg(jsonb_build_object('version_id',m.id,'version_code',m.code,
     'version',m.version,'state',m.state,'title',m.title) ORDER BY m.version DESC)
     FROM matched m WHERE m.form_id=f.id)) AS row
 FROM fieldmaps.forms f JOIN fieldmaps.projects p ON p.id=f.project_id
 JOIN fieldmaps.organizations o ON o.id=f.organization_id
 WHERE f.id IN (SELECT form_id FROM matched)
) forms),'[]'::jsonb),
'used_in_forms',(SELECT count(DISTINCT form_id) FROM matched),
'dependent_variables',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'code',v.code,
 'label',v.settings->>'label','level',v.level,'organization_id',v.organization_id,
 'project_id',v.project_id,'site_id',v.site_id) ORDER BY v.code,v.id)
 FROM fieldmaps.library_variables v WHERE
 (v.level='universal' OR (v.level='organization' AND v.organization_id=:org)
 OR (CAST(:project AS uuid) IS NOT NULL AND v.project_id=:project))
 AND (jsonb_path_exists(v.settings,'$.dependsOn.**.question ? (@ == $target)',
   jsonb_build_object('target',CAST(CAST(:id AS uuid) AS text)))
   OR v.settings->'dynamicFrom'->>'question'=CAST(CAST(:id AS uuid) AS text))),'[]'::jsonb),
 'can_edit',false,'templates',COALESCE((
 SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'level',t.level,
  'organization_id',t.organization_id) ORDER BY t.name,t.id)
 FROM fieldmaps.form_templates t JOIN fieldmaps.form_template_variables x ON x.template_id=t.id
 WHERE x.variable_id=:id AND (t.level='universal' OR t.organization_id=:org)
 ),'[]'::jsonb))::text
"""
)

DELETE_VARIABLE: Final = text(
    "SELECT fieldmaps_private.delete_library_variable(:org,:project,:id,:expected_id,:revision)"
)

CREATE_VARIABLES: Final = text(
    "SELECT fieldmaps_private.create_library_variables(:org,:project,CAST(:items AS jsonb))"
)
REPLACE_VARIABLE: Final = text(
    "SELECT fieldmaps_private.replace_library_variable("
    ":org,:project,:id,:expected_id,:revision,CAST(:body AS jsonb))"
)

TEMPLATE_SCOPE: Final = "(t.level='universal' OR t.organization_id=:org)"
TEMPLATE_SUMMARY: Final = """
jsonb_build_object('id',t.id,'level',t.level,'organization_id',t.organization_id,
 'name',t.name,'description',t.description,'round',t.round,'revision',t.revision,
 'variable_count',count(x.variable_id))
"""
TEMPLATES: Final = text(
    "SELECT (" + TEMPLATE_SUMMARY + ")::text FROM fieldmaps.form_templates t "  # noqa: S608
    "LEFT JOIN fieldmaps.form_template_variables x ON x.template_id=t.id WHERE "
    + TEMPLATE_SCOPE
    + " GROUP BY t.id ORDER BY t.level DESC,t.name,t.id"
)
TEMPLATE_DETAIL_FIELDS: Final = (
    TEMPLATE_SUMMARY
    + """
||jsonb_build_object('variable_ids',jsonb_agg(x.variable_id ORDER BY x.position),
                     'created_at',t.created_at,'updated_at',t.updated_at)
"""
)
TEMPLATE_DETAIL: Final = text(
    "SELECT (" + TEMPLATE_DETAIL_FIELDS + ")::text FROM fieldmaps.form_templates t "  # noqa: S608
    "LEFT JOIN fieldmaps.form_template_variables x ON x.template_id=t.id WHERE "
    + TEMPLATE_SCOPE
    + " AND t.id=:id GROUP BY t.id"
)
TEMPLATES_USING_VARIABLE: Final = text(
    "SELECT (" + TEMPLATE_DETAIL_FIELDS + ")::text FROM fieldmaps.form_templates t "  # noqa: S608
    "LEFT JOIN fieldmaps.form_template_variables x ON x.template_id=t.id WHERE "
    + TEMPLATE_SCOPE
    + " AND EXISTS (SELECT FROM fieldmaps.form_template_variables a "
    "WHERE a.template_id=t.id AND a.variable_id=:id) GROUP BY t.id ORDER BY t.name,t.id"
)
TEMPLATE_VARIABLES: Final = text(
    """
SELECT (to_jsonb(v)-'group_name'||jsonb_build_object('group',v.group_name))::text
FROM fieldmaps.form_template_variables x
JOIN fieldmaps.form_templates t ON t.id=x.template_id
JOIN fieldmaps.library_variables v ON v.id=x.variable_id
WHERE x.template_id=:id AND """
    + TEMPLATE_SCOPE
    + """
 AND (v.level='universal' OR (v.level='organization' AND v.organization_id=t.organization_id))
ORDER BY x.position
"""
)
CREATE_TEMPLATE: Final = text(
    "SELECT fieldmaps_private.create_library_template(:org,CAST(:body AS jsonb))"
)
REPLACE_TEMPLATE: Final = text(
    "SELECT fieldmaps_private.replace_library_template("
    ":org,:id,:expected_id,:revision,CAST(:body AS jsonb))"
)
DELETE_TEMPLATE: Final = text(
    "SELECT fieldmaps_private.delete_library_template(:org,:id,:expected_id,:revision)"
)
LOCK_TEMPLATE_START: Final = text(
    "SELECT fieldmaps_private.lock_library_template_start(:org,:project)"
)
