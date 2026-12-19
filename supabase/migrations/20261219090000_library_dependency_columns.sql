-- DB-23: each variable and its required ancestors must be copyable together.
-- Apply after the existing write migration, including on local stacks that already have it.
CREATE FUNCTION fieldmaps_private.validate_library_required_columns(changed uuid[], creating boolean)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  blocked record;
  duplicate_column text;
  base jsonb;
  blockers jsonb := '[]';
  issues jsonb := '[]';
  own_issues jsonb;
BEGIN
  FOR blocked IN
    WITH RECURSIVE affected(id) AS (
      SELECT unnest(changed)
      UNION
      -- A change to an ancestor can introduce a conflict anywhere below it.
      SELECT child.id FROM affected a
      JOIN fieldmaps.library_variables parent ON parent.id=a.id
      JOIN fieldmaps.library_variables child ON
        (parent.level='universal' OR (
          child.organization_id=parent.organization_id
          AND (parent.project_id IS NULL OR child.project_id=parent.project_id)
          AND (parent.site_id IS NULL OR child.site_id=parent.site_id)))
        AND (jsonb_path_exists(child.settings,'$.dependsOn.**.question ? (@ == $target)',
              jsonb_build_object('target',parent.id::text))
          OR child.settings#>>'{dynamicFrom,question}'=parent.id::text)
    ), required(root_id,variable_id) AS (
      SELECT id,id FROM affected
      UNION
      -- Deduplicate by identity, so two paths to the same ancestor count once.
      SELECT r.root_id,parent.id FROM required r
      JOIN fieldmaps.library_variables child ON child.id=r.variable_id
      CROSS JOIN LATERAL fieldmaps_private.library_edges(child.settings) edge
      JOIN fieldmaps.library_variables parent ON parent.id::text=edge.node->>'question'
        AND (parent.level='universal' OR (
          parent.organization_id=child.organization_id
          AND (parent.project_id IS NULL OR parent.project_id=child.project_id)
          AND (parent.site_id IS NULL OR parent.site_id=child.site_id)))
    ), collisions AS (
      SELECT r.root_id,v.settings->>'exportColumn' AS data_column
      FROM required r JOIN fieldmaps.library_variables v ON v.id=r.variable_id
      GROUP BY r.root_id,v.settings->>'exportColumn' HAVING count(*)>1
    )
    SELECT v.*, array_agg(c.data_column ORDER BY c.data_column) AS duplicate_columns
    FROM collisions c JOIN fieldmaps.library_variables v ON v.id=c.root_id
    GROUP BY v.id
    ORDER BY (v.id=ANY(changed)) DESC,v.code,v.id
  LOOP
    IF blocked.id=ANY(changed) THEN
      base := CASE WHEN creating
        THEN jsonb_build_array('items',array_position(changed,blocked.id)-1,'settings')
        ELSE '["settings"]'::jsonb END;
      own_issues := '[]'::jsonb;
      FOREACH duplicate_column IN ARRAY blocked.duplicate_columns LOOP
        own_issues := own_issues||jsonb_build_array(jsonb_build_object(
          'kind','duplicate_column','path',base,'data_column',duplicate_column));
      END LOOP;
      RAISE EXCEPTION USING ERRCODE='FM012', MESSAGE='Required variables share a data column',
        DETAIL=jsonb_build_object('issues',own_issues)::text;
    END IF;
    blockers := blockers||jsonb_build_array(jsonb_build_object(
      'id',blocked.id,'level',blocked.level,'code',blocked.code,'label',blocked.settings->>'label',
      'organization_id',blocked.organization_id,'project_id',blocked.project_id,'site_id',blocked.site_id));
    FOREACH duplicate_column IN ARRAY blocked.duplicate_columns LOOP
      issues := issues||jsonb_build_array(jsonb_build_object(
        'kind','duplicate_column','path','["settings"]'::jsonb,
        'variable_ids',jsonb_build_array(blocked.id),'data_column',duplicate_column));
    END LOOP;
  END LOOP;
  IF blockers<>'[]'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='FM013', MESSAGE='Dependent variables would share a data column',
      DETAIL=jsonb_build_object('issues',issues,'variables',blockers,'templates','[]'::jsonb)::text;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION fieldmaps_private.validate_library_required_columns(uuid[],boolean)
 FROM PUBLIC,anon,authenticated,service_role,fieldmaps_api;

CREATE OR REPLACE FUNCTION fieldmaps_private.validate_library_graph(changed uuid[], creating boolean)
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
