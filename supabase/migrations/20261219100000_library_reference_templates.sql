-- DB-24: replace only the two legacy, migration-owned starter templates.
-- This is a forward migration. Research forms, versions and observations stay intact.
-- No Universal recipe has a complete approved variable manifest yet.
-- Hold the lock across validation, replacement and grants, including under the CLI.
BEGIN;
LOCK TABLE fieldmaps.form_templates IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM fieldmaps.form_templates t
    LEFT JOIN (VALUES
      ('behaviour-mapping','Behaviour mapping',
       'The child''s age range, up to two play types with their kinds of play, how intense it is, wildlife and a description of the play. Asked at each observation.',
       '020577de4b49b54fc04f56d028299f2e24f10570120191de2dd9240bb4331f36'),
      ('zone-inventory','Zone inventory',
       'Weather, wind and shade, then the natural and manufactured loose parts a zone has. Asked once per zone in an Inventory round.',
       'd0293227f7663f5ae86cb109d14d8843a86ac70664f8aebe4acd277f087e8805')
    ) expected(code,title,summary,definition_sha256) USING (code)
    WHERE expected.code IS NULL OR t.schema_version<>3
      OR t.title IS DISTINCT FROM expected.title OR t.summary IS DISTINCT FROM expected.summary
      OR encode(sha256(convert_to(t.definition::text,'UTF8')),'hex') IS DISTINCT FROM expected.definition_sha256
  ) THEN
    RAISE EXCEPTION 'Unexpected legacy template; review before replacing template storage';
  END IF;
END;
$$;
DROP TABLE fieldmaps.form_templates;

CREATE TABLE fieldmaps.form_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  level text NOT NULL CHECK (level IN ('universal','organization')),
  organization_id uuid REFERENCES fieldmaps.organizations(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200 AND length(btrim(name))>0),
  description text NOT NULL CHECK (length(description)<=1000),
  round text NOT NULL CHECK (round IN ('standard','inventory')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now() CHECK (isfinite(created_at)),
  updated_at timestamptz NOT NULL DEFAULT now() CHECK (isfinite(updated_at)),
  CHECK ((level='universal')=(organization_id IS NULL))
);
CREATE INDEX form_templates_org_scope ON fieldmaps.form_templates(organization_id,level);
CREATE TABLE fieldmaps.form_template_variables (
  template_id uuid NOT NULL REFERENCES fieldmaps.form_templates(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 299),
  variable_id uuid NOT NULL REFERENCES fieldmaps.library_variables(id) ON DELETE RESTRICT,
  PRIMARY KEY (template_id,position),
  UNIQUE (template_id,variable_id)
);
CREATE INDEX form_template_variables_reverse ON fieldmaps.form_template_variables(variable_id,template_id);
ALTER TABLE fieldmaps.form_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE fieldmaps.form_template_variables ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fieldmaps.form_templates,fieldmaps.form_template_variables
  FROM PUBLIC,anon,authenticated,service_role,fieldmaps_api;
GRANT SELECT ON fieldmaps.form_templates,fieldmaps.form_template_variables TO fieldmaps_api;
CREATE POLICY template_read ON fieldmaps.form_templates FOR SELECT TO fieldmaps_api USING (
  (level='universal' AND (SELECT
    EXISTS (SELECT FROM fieldmaps.organizations o WHERE fieldmaps_private.has_org_role(o.id,ARRAY['owner','admin'])) OR
    EXISTS (SELECT FROM fieldmaps.projects p WHERE fieldmaps_private.has_project_role(p.id,ARRAY['viewer','manager']))))
  OR (level='organization' AND organization_id IN (
    SELECT o.id FROM fieldmaps.organizations o WHERE fieldmaps_private.has_org_role(o.id,ARRAY['owner','admin'])
    UNION SELECT p.organization_id FROM fieldmaps.projects p WHERE fieldmaps_private.has_project_role(p.id,ARRAY['viewer','manager'])))
);
CREATE POLICY template_items_read ON fieldmaps.form_template_variables FOR SELECT TO fieldmaps_api USING (
  EXISTS (SELECT FROM fieldmaps.form_templates t WHERE t.id=template_id)
);

-- Check the ordered proposed recipe, using the same graph edges and option rules as variable writes.
-- A foreign identity is indistinguishable from a missing one.
CREATE FUNCTION fieldmaps_private.library_template_issues(p_org uuid, ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  item fieldmaps.library_variables;
  parent fieldmaps.library_variables;
  edge record;
  i integer;
  parent_position integer;
  problem text;
  base jsonb;
  columns text[] := ARRAY[]::text[];
  seen_ids uuid[] := ARRAY[]::uuid[];
  data_column text;
  observer_seen boolean := false;
  issues jsonb := '[]';
BEGIN
  IF ids IS NULL OR cardinality(ids) NOT BETWEEN 1 AND 300 THEN
    RETURN '[{"kind":"invalid_settings","path":["variable_ids"]}]'::jsonb;
  END IF;
  FOR i IN 1..cardinality(ids) LOOP
    base := jsonb_build_array('variable_ids',i-1);
    SELECT * INTO item FROM fieldmaps.library_variables v
    WHERE v.id=ids[i] AND (v.level='universal' OR v.organization_id=p_org);
    problem := NULL;
    IF NOT FOUND THEN
      problem := 'reference_unavailable';
    ELSIF item.level NOT IN ('universal','organization') THEN
      problem := 'reference_scope';
    ELSIF item.id=ANY(seen_ids) THEN
      problem := 'duplicate_variable';
    END IF;
    IF problem IS NOT NULL THEN
      issues := issues||jsonb_build_array(jsonb_build_object('kind',problem,'path',base));
      CONTINUE;
    END IF;
    seen_ids := array_append(seen_ids,item.id);
    data_column := item.settings->>'exportColumn';
    IF data_column=ANY(columns) THEN
      issues := issues||jsonb_build_array(jsonb_build_object(
        'kind','duplicate_column','path',base,'data_column',data_column));
    END IF;
    columns := array_append(columns,data_column);
    IF item.settings->>'role'='observer' THEN
      IF observer_seen THEN
        issues := issues||jsonb_build_array(jsonb_build_object('kind','invalid_settings','path',base));
      END IF;
      observer_seen := true;
    END IF;
    FOR edge IN SELECT * FROM fieldmaps_private.library_edges(item.settings) LOOP
      parent_position := array_position(ids::text[],edge.node->>'question');
      IF parent_position IS NULL THEN
        problem := 'parent_missing';
      ELSIF parent_position>=i THEN
        problem := 'parent_order';
      ELSE
        SELECT * INTO parent FROM fieldmaps.library_variables v
        WHERE v.id=ids[parent_position]
          AND (v.level='universal' OR (v.level='organization' AND v.organization_id=p_org));
        problem := CASE WHEN NOT FOUND THEN 'reference_unavailable'
          ELSE fieldmaps_private.library_edge_problem(edge.node,parent.settings) END;
      END IF;
      IF problem IS NOT NULL THEN
        issues := issues||jsonb_build_array(jsonb_build_object('kind',problem,'path',base));
      END IF;
    END LOOP;
  END LOOP;
  RETURN issues;
END;
$$;

CREATE FUNCTION fieldmaps_private.library_template_body(p_body jsonb) RETURNS uuid[]
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE ids uuid[];
BEGIN
  IF jsonb_typeof(p_body) IS DISTINCT FROM 'object' OR
    (p_body-ARRAY['name','description','round','variable_ids'])<>'{}'::jsonb THEN
    PERFORM fieldmaps_private.library_invalid('immutable_field','[]');
  END IF;
  IF jsonb_typeof(p_body->'name') IS DISTINCT FROM 'string'
    OR length(p_body->>'name') NOT BETWEEN 1 AND 200 OR btrim(p_body->>'name')=''
    OR jsonb_typeof(p_body->'description') IS DISTINCT FROM 'string'
    OR length(p_body->>'description')>1000
    OR coalesce(p_body->>'round','') NOT IN ('standard','inventory') THEN
    PERFORM fieldmaps_private.library_invalid('invalid_settings','[]');
  END IF;
  IF jsonb_typeof(p_body->'variable_ids') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_body->'variable_ids') NOT BETWEEN 1 AND 300 THEN
    PERFORM fieldmaps_private.library_invalid('invalid_settings','["variable_ids"]');
  END IF;
  IF EXISTS (SELECT FROM jsonb_array_elements(p_body->'variable_ids') e
    WHERE jsonb_typeof(e) IS DISTINCT FROM 'string'
    OR (e#>>'{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    PERFORM fieldmaps_private.library_invalid('reference_unavailable','["variable_ids"]');
  END IF;
  SELECT array_agg(value::uuid ORDER BY ord) INTO ids
    FROM jsonb_array_elements_text(p_body->'variable_ids') WITH ORDINALITY v(value,ord);
  RETURN ids;
END;
$$;

CREATE FUNCTION fieldmaps_private.validate_library_template(p_org uuid, ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE issues jsonb := fieldmaps_private.library_template_issues(p_org,ids);
BEGIN
  IF issues<>'[]'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='FM012', MESSAGE='Invalid reference template',
      DETAIL=jsonb_build_object('issues',issues)::text;
  END IF;
END;
$$;

-- These entry points derive all ownership from the authenticated context under the write lock.
CREATE FUNCTION fieldmaps_private.create_library_template(p_org uuid, body jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ids uuid[];
  template uuid;
BEGIN
  PERFORM fieldmaps_private.lock_library_write(p_org);
  PERFORM fieldmaps_private.library_write_access(p_org,NULL,'organization',NULL);
  ids := fieldmaps_private.library_template_body(body);
  PERFORM fieldmaps_private.validate_library_template(p_org,ids);
  INSERT INTO fieldmaps.form_templates(level,organization_id,name,description,round)
  VALUES('organization',p_org,body->>'name',body->>'description',body->>'round') RETURNING id INTO template;
  INSERT INTO fieldmaps.form_template_variables(template_id,position,variable_id)
  SELECT template,ord-1,id FROM unnest(ids) WITH ORDINALITY v(id,ord);
  RETURN template;
END;
$$;

CREATE FUNCTION fieldmaps_private.library_template_write_target(
  p_org uuid,p_id uuid,p_expected_id uuid,p_revision bigint
) RETURNS fieldmaps.form_templates LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE item fieldmaps.form_templates;
BEGIN
  PERFORM fieldmaps_private.lock_library_write(p_org);
  PERFORM fieldmaps_private.library_write_access(p_org,NULL,'organization',NULL);
  SELECT * INTO item FROM fieldmaps.form_templates t
  WHERE t.id=p_id AND (t.level='universal' OR t.organization_id=p_org);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown template'; END IF;
  IF item.level='universal' THEN RAISE EXCEPTION USING ERRCODE='FM006', MESSAGE='Read only template'; END IF;
  IF p_expected_id IS NULL OR p_revision IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='FM010', MESSAGE='Missing precondition';
  END IF;
  IF item.id<>p_expected_id OR item.revision<>p_revision THEN
    RAISE EXCEPTION USING ERRCODE='FM009', MESSAGE='Changed template';
  END IF;
  RETURN item;
END;
$$;

CREATE FUNCTION fieldmaps_private.replace_library_template(
  p_org uuid,p_id uuid,p_expected_id uuid,p_revision bigint,body jsonb
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  item fieldmaps.form_templates;
  ids uuid[];
BEGIN
  item := fieldmaps_private.library_template_write_target(p_org,p_id,p_expected_id,p_revision);
  IF item.revision>=9007199254740991 THEN RAISE EXCEPTION USING ERRCODE='FM009', MESSAGE='Revision limit'; END IF;
  ids := fieldmaps_private.library_template_body(body);
  PERFORM fieldmaps_private.validate_library_template(p_org,ids);
  UPDATE fieldmaps.form_templates SET name=body->>'name',description=body->>'description',
    round=body->>'round',revision=revision+1,updated_at=clock_timestamp() WHERE id=p_id;
  DELETE FROM fieldmaps.form_template_variables WHERE template_id=p_id;
  INSERT INTO fieldmaps.form_template_variables(template_id,position,variable_id)
  SELECT p_id,ord-1,id FROM unnest(ids) WITH ORDINALITY v(id,ord);
END;
$$;

CREATE FUNCTION fieldmaps_private.delete_library_template(
  p_org uuid,p_id uuid,p_expected_id uuid,p_revision bigint
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM fieldmaps_private.library_template_write_target(p_org,p_id,p_expected_id,p_revision);
  DELETE FROM fieldmaps.form_templates WHERE id=p_id;
END;
$$;

CREATE FUNCTION fieldmaps_private.lock_library_template_start(p_org uuid,p_project uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM fieldmaps_private.lock_library_write(p_org);
  PERFORM fieldmaps_private.library_write_access(p_org,p_project,'project',NULL);
END;
$$;

-- Reuse the existing variable graph validator and collect template blockers under the same lock.
-- Templates reference all their ancestors, so every impacted recipe contains a changed variable.
CREATE FUNCTION fieldmaps_private.validate_library_variable_graph(changed uuid[], creating boolean)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  child fieldmaps.library_variables;
  parent fieldmaps.library_variables;
  edge record;
  base jsonb;
  problem text;
  blockers jsonb := '[]';
  issues jsonb := '[]';
BEGIN
  FOR child IN SELECT v.* FROM fieldmaps.library_variables v
    WHERE v.id=ANY(changed) OR EXISTS (
      SELECT FROM fieldmaps.library_variables c WHERE c.id=ANY(changed)
        AND (c.level='universal' OR (v.organization_id=c.organization_id
          AND (c.level='organization' OR v.project_id=c.project_id)))
        AND (jsonb_path_exists(v.settings,'$.dependsOn.**.question ? (@ == $target)',
            jsonb_build_object('target',c.id::text)) OR v.settings#>>'{dynamicFrom,question}'=c.id::text))
    ORDER BY (v.id=ANY(changed)) DESC,v.code,v.id
  LOOP
    base := CASE WHEN creating THEN jsonb_build_array('items',array_position(changed,child.id)-1,'settings')
                 ELSE '["settings"]'::jsonb END;
    IF child.id=ANY(changed) THEN
      PERFORM fieldmaps_private.check_library_settings(child.settings,base);
    END IF;
    FOR edge IN SELECT * FROM fieldmaps_private.library_edges(child.settings) LOOP
      IF NOT child.id=ANY(changed) AND NOT EXISTS (
        SELECT FROM unnest(changed) id WHERE id::text=edge.node->>'question'
      ) THEN CONTINUE; END IF;
      SELECT * INTO parent FROM fieldmaps.library_variables v
        WHERE v.id::text=edge.node->>'question' AND
          (v.level='universal' OR v.organization_id=child.organization_id);
      IF NOT FOUND THEN
        problem := 'reference_unavailable';
      ELSIF (parent.project_id IS NOT NULL AND parent.project_id IS DISTINCT FROM child.project_id)
         OR (parent.site_id IS NOT NULL AND parent.site_id IS DISTINCT FROM child.site_id) THEN
        problem := 'reference_scope';
      ELSE
        problem := fieldmaps_private.library_edge_problem(edge.node,parent.settings);
      END IF;
      IF problem IS NULL THEN CONTINUE; END IF;
      IF child.id=ANY(changed) THEN
        PERFORM fieldmaps_private.library_invalid(problem,base||edge.location||'["question"]');
      END IF;
      blockers := blockers||jsonb_build_array(jsonb_build_object(
         'id',child.id,'level',child.level,'code',child.code,'label',child.settings->>'label',
         'organization_id',child.organization_id,'project_id',child.project_id,'site_id',child.site_id));
      issues := issues||jsonb_build_array(jsonb_build_object(
         'kind',problem,'path',base,'variable_ids',jsonb_build_array(child.id)));
      EXIT;
    END LOOP;
  END LOOP;
  IF blockers<>'[]'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='FM013', MESSAGE='Dependent variables would break',
      DETAIL=jsonb_build_object('issues',issues,'variables',blockers,'templates','[]'::jsonb)::text;
  END IF;
  -- UNION deduplicates visited pairs, including on diamond graphs and cycles.
  IF EXISTS (
    WITH RECURSIVE reach(origin,ref) AS (
      SELECT v.id,e.node->>'question' FROM fieldmaps.library_variables v,
        LATERAL fieldmaps_private.library_edges(v.settings) e WHERE v.id=ANY(changed)
      UNION
      SELECT r.origin,e.node->>'question' FROM reach r
        JOIN fieldmaps.library_variables v ON v.id::text=r.ref
        CROSS JOIN LATERAL fieldmaps_private.library_edges(v.settings) e
    ) SELECT FROM reach WHERE origin::text=ref
  ) THEN
    PERFORM fieldmaps_private.library_invalid('reference_cycle',
      CASE WHEN creating THEN '["items"]'::jsonb ELSE '["settings"]'::jsonb END);
  END IF;
  PERFORM fieldmaps_private.validate_library_required_columns(changed,creating);
END;
$$;

CREATE OR REPLACE FUNCTION fieldmaps_private.validate_library_graph(changed uuid[], creating boolean)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  graph_detail text;
  graph jsonb := '{}';
  item record;
  problems jsonb;
  issues jsonb := '[]';
  templates jsonb := '[]';
BEGIN
  BEGIN
    PERFORM fieldmaps_private.validate_library_variable_graph(changed,creating);
  EXCEPTION WHEN SQLSTATE 'FM013' THEN
    GET STACKED DIAGNOSTICS graph_detail = PG_EXCEPTION_DETAIL;
    graph := graph_detail::jsonb;
  END;
  FOR item IN
    SELECT t.id,t.name,t.level,t.organization_id,array_agg(v.variable_id ORDER BY v.position) AS ids
    FROM fieldmaps.form_templates t JOIN fieldmaps.form_template_variables v ON v.template_id=t.id
    WHERE EXISTS (SELECT FROM fieldmaps.form_template_variables x
                   WHERE x.template_id=t.id AND x.variable_id=ANY(changed))
    GROUP BY t.id ORDER BY t.name,t.id
  LOOP
    problems := fieldmaps_private.library_template_issues(item.organization_id,item.ids);
    IF problems<>'[]'::jsonb THEN
      templates := templates||jsonb_build_array(jsonb_build_object(
        'id',item.id,'name',item.name,'level',item.level,'organization_id',item.organization_id));
      SELECT issues||jsonb_agg(p||jsonb_build_object('template_id',item.id,'path','["settings"]'::jsonb))
        INTO issues FROM jsonb_array_elements(problems) p;
    END IF;
  END LOOP;
  IF templates<>'[]'::jsonb OR graph<>'{}'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='FM013', MESSAGE='Dependent library entries would break',
      DETAIL=jsonb_build_object('issues',coalesce(graph->'issues','[]')||issues,
        'variables',coalesce(graph->'variables','[]'),'templates',templates)::text;
  END IF;
END;
$$;

-- Extend guarded deletion without relying on a generic foreign-key-violation error.
CREATE OR REPLACE FUNCTION fieldmaps_private.delete_library_variable(
  p_org uuid,p_project uuid,p_id uuid,p_expected_id uuid,p_revision bigint
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  item fieldmaps.library_variables%ROWTYPE;
  blockers jsonb;
  templates jsonb;
BEGIN
  PERFORM fieldmaps_private.lock_library_write(p_org);
  IF p_project IS NOT NULL AND NOT EXISTS (
    SELECT FROM fieldmaps.projects WHERE id=p_project AND organization_id=p_org
  ) THEN RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown context'; END IF;
  IF (p_project IS NULL AND fieldmaps_private.has_org_role(p_org,ARRAY['owner','admin']) IS NOT TRUE)
    OR (p_project IS NOT NULL AND fieldmaps_private.has_project_role(p_project,ARRAY['manager']) IS NOT TRUE) THEN
    RAISE EXCEPTION USING ERRCODE='FM006', MESSAGE='Write access required';
  END IF;
  SELECT * INTO item FROM fieldmaps.library_variables v WHERE v.id=p_id AND
    (v.level='universal' OR (v.organization_id=p_org AND (v.level='organization' OR v.project_id=p_project)));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown variable'; END IF;
  IF item.level='universal' OR (item.level='organization' AND
      fieldmaps_private.has_org_role(p_org,ARRAY['owner','admin']) IS NOT TRUE) THEN
    RAISE EXCEPTION USING ERRCODE='FM006', MESSAGE='Variable is read only';
  END IF;
  IF p_expected_id IS NULL OR p_revision IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='FM010', MESSAGE='Missing precondition';
  END IF;
  IF item.id<>p_expected_id OR item.revision<>p_revision THEN
    RAISE EXCEPTION USING ERRCODE='FM009', MESSAGE='Changed variable';
  END IF;
  SELECT jsonb_agg(jsonb_build_object(
    'id',v.id,'level',v.level,'code',v.code,'label',v.settings->>'label',
    'organization_id',v.organization_id,'project_id',v.project_id,'site_id',v.site_id) ORDER BY v.code,v.id)
  INTO blockers FROM fieldmaps.library_variables v
  WHERE v.organization_id=p_org AND (item.level='organization' OR v.project_id=item.project_id)
    AND (jsonb_path_exists(v.settings,'$.dependsOn.**.question ? (@ == $target)',
        jsonb_build_object('target',p_id::text)) OR v.settings#>>'{dynamicFrom,question}'=p_id::text);
  SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'level',t.level,'organization_id',t.organization_id)
    ORDER BY t.name,t.id) INTO templates
  FROM fieldmaps.form_templates t JOIN fieldmaps.form_template_variables v ON v.template_id=t.id
  WHERE v.variable_id=p_id AND t.organization_id=p_org;
  IF blockers IS NOT NULL OR templates IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='FM011', MESSAGE='Variable in use',
      DETAIL=jsonb_build_object('variables',coalesce(blockers,'[]'),'templates',coalesce(templates,'[]'))::text;
  END IF;
  DELETE FROM fieldmaps.library_variables WHERE id=item.id;
END;
$$;

REVOKE ALL ON FUNCTION fieldmaps_private.library_template_issues(uuid,uuid[]),
  fieldmaps_private.library_template_body(jsonb),fieldmaps_private.validate_library_template(uuid,uuid[]),
  fieldmaps_private.library_template_write_target(uuid,uuid,uuid,bigint),
  fieldmaps_private.validate_library_graph(uuid[],boolean),fieldmaps_private.validate_library_variable_graph(uuid[],boolean),
  fieldmaps_private.create_library_template(uuid,jsonb),
  fieldmaps_private.replace_library_template(uuid,uuid,uuid,bigint,jsonb),
  fieldmaps_private.delete_library_template(uuid,uuid,uuid,bigint),
  fieldmaps_private.lock_library_template_start(uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,fieldmaps_api;
GRANT EXECUTE ON FUNCTION fieldmaps_private.create_library_template(uuid,jsonb),
  fieldmaps_private.replace_library_template(uuid,uuid,uuid,bigint,jsonb),
  fieldmaps_private.delete_library_template(uuid,uuid,uuid,bigint),
  fieldmaps_private.lock_library_template_start(uuid,uuid) TO fieldmaps_api;

COMMIT;
