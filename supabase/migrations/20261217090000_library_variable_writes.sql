-- DB-23. All helpers are internal. Only the last two entry points may be called by the API.
CREATE FUNCTION fieldmaps_private.library_invalid(kind text, path jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE='FM012', MESSAGE='Invalid library variable',
    DETAIL=jsonb_build_object('issues',jsonb_build_array(jsonb_build_object('kind',kind,'path',path)))::text;
END;
$$;

-- Walk only condition nodes. Never treat prose, option keys or openedBy as references.
CREATE FUNCTION fieldmaps_private.library_edges(s jsonb)
RETURNS TABLE (node jsonb, path text[], location jsonb)
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  edge record;
  leaves int := 0;
BEGIN
  FOR edge IN
    WITH RECURSIVE tree(n,p,loc,depth) AS (
      SELECT s->'dependsOn', ARRAY['dependsOn'], '["dependsOn"]'::jsonb, 1 WHERE s ? 'dependsOn'
      UNION ALL
      SELECT x.value, t.p||ARRAY['of',(x.ord-1)::text], t.loc||jsonb_build_array('of',x.ord-1), t.depth+1
      FROM tree t CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(t.n->'of')='array' THEN t.n->'of' ELSE '[]' END
      ) WITH ORDINALITY x(value,ord)
      WHERE t.depth<=8 AND t.n->>'kind' IN ('all','any')
    ) SELECT * FROM tree
  LOOP
    IF edge.depth>8 OR jsonb_typeof(edge.n) IS DISTINCT FROM 'object'
       OR NOT edge.n ? 'kind' THEN
      PERFORM fieldmaps_private.library_invalid('invalid_settings',edge.loc);
    END IF;
    IF edge.n->>'kind' IN ('all','any') THEN
      IF jsonb_typeof(edge.n->'of') IS DISTINCT FROM 'array' OR edge.n->'of'='[]'::jsonb THEN
        PERFORM fieldmaps_private.library_invalid('invalid_settings',edge.loc);
      END IF;
      CONTINUE;
    END IF;
    leaves := leaves+1;
    IF leaves>64 OR coalesce(edge.n->>'kind','') NOT IN ('answered','equals','notEquals','includes')
       OR (edge.n->>'kind'<>'answered' AND (jsonb_typeof(edge.n->'option') IS DISTINCT FROM 'string'
          OR edge.n->>'option'='')) THEN
      PERFORM fieldmaps_private.library_invalid('invalid_settings',edge.loc);
    END IF;
    RETURN QUERY SELECT edge.n,edge.p,edge.loc;
  END LOOP;
  IF s ? 'dynamicFrom' THEN
    RETURN QUERY SELECT (s->'dynamicFrom')||'{"kind":"dynamic"}'::jsonb,
      ARRAY['dynamicFrom'],'["dynamicFrom"]'::jsonb;
  END IF;
END;
$$;

CREATE FUNCTION fieldmaps_private.library_options_valid(opts jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(opts)='array' THEN
    jsonb_array_length(opts)<=200 AND NOT EXISTS (
      SELECT FROM jsonb_array_elements(opts) o
      WHERE jsonb_typeof(o->'code') IS DISTINCT FROM 'string' OR o->>'code'=''
        OR jsonb_typeof(o->'label') IS DISTINCT FROM 'string' OR o->>'label'=''
    ) AND jsonb_array_length(opts)=(SELECT count(DISTINCT o->>'code') FROM jsonb_array_elements(opts) o)
    ELSE false END
$$;

CREATE FUNCTION fieldmaps_private.check_library_settings(s jsonb, base jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE grp jsonb;
BEGIN
  IF octet_length(s::text)>32768 THEN
    RAISE EXCEPTION USING ERRCODE='FM015', MESSAGE='Settings exceed size limit';
  END IF;
  IF jsonb_typeof(s) IS DISTINCT FROM 'object' OR s ?| ARRAY['id','code','act','librarySource']
     OR coalesce(s->>'kind','') NOT IN ('one','many','dateTime','number','text')
     OR EXISTS (SELECT FROM unnest(ARRAY['label','source','exportColumn']) k
        WHERE jsonb_typeof(s->k) IS DISTINCT FROM 'string' OR btrim(s->>k)='')
     OR length(s->>'label')>200 OR length(s->>'exportColumn')>100 OR length(s->>'source')>2000
     OR length(s->>'hint')>2000 OR NOT fieldmaps_private.library_options_valid(coalesce(s->'options','[]'))
     OR (s->>'kind' NOT IN ('one','many') AND (s ? 'dynamicFrom' OR s->'options'<>'[]'::jsonb))
     OR (s->>'kind' IN ('one','many') AND coalesce(s->'options','[]')='[]'::jsonb
         AND NOT s ?| ARRAY['dynamicFrom','optionsPending']) THEN
    PERFORM fieldmaps_private.library_invalid('invalid_settings',base);
  END IF;
  IF s ? 'dynamicFrom' THEN
    IF jsonb_typeof(s#>'{dynamicFrom,sets}') IS DISTINCT FROM 'object'
       OR s#>'{dynamicFrom,sets}'='{}'::jsonb THEN
      PERFORM fieldmaps_private.library_invalid('invalid_settings',base||'["dynamicFrom"]');
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(s#>'{dynamicFrom,sets}'))>200 THEN
      PERFORM fieldmaps_private.library_invalid('invalid_settings',base||'["dynamicFrom","sets"]');
    END IF;
    FOR grp IN SELECT value FROM jsonb_each(s#>'{dynamicFrom,sets}') LOOP
      IF grp->>'exportColumn' IS DISTINCT FROM s->>'exportColumn'
         OR NOT fieldmaps_private.library_options_valid(grp->'options') OR grp->'options'='[]'::jsonb THEN
        PERFORM fieldmaps_private.library_invalid('invalid_settings',base||'["dynamicFrom","sets"]');
      END IF;
    END LOOP;
  END IF;
END;
$$;

CREATE FUNCTION fieldmaps_private.library_edge_problem(n jsonb, parent jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  op text := n->>'kind';
  kind text := parent->>'kind';
  literal text := n->>'option';
  mode text := parent#>>'{dateTime,mode}';
BEGIN
  IF op='answered' THEN RETURN NULL; END IF;
  IF op='dynamic' THEN
    IF kind<>'one' THEN RETURN 'reference_type'; END IF;
    IF EXISTS (SELECT FROM jsonb_object_keys(n->'sets') k
       WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(parent->'options') o WHERE o->>'code'=k))
    THEN RETURN 'option_missing'; END IF;
    RETURN NULL;
  END IF;
  IF (op='includes' AND kind<>'many') OR (op<>'includes' AND kind NOT IN ('one','text','dateTime'))
    THEN RETURN 'reference_type'; END IF;
  IF kind IN ('one','many') THEN
    IF NOT EXISTS (SELECT FROM jsonb_array_elements(parent->'options') o WHERE o->>'code'=literal)
      AND NOT EXISTS (SELECT FROM jsonb_each(parent#>'{dynamicFrom,sets}') g,
        LATERAL jsonb_array_elements(g.value->'options') o WHERE o->>'code'=literal)
    THEN RETURN 'option_missing'; END IF;
  ELSIF kind='text' THEN
    IF length(literal)>(parent->>'maxLength')::bigint THEN RETURN 'reference_type'; END IF;
  ELSIF kind='dateTime' THEN
    IF mode IN ('date','dateTime') AND (left(literal,10) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       OR NOT pg_input_is_valid(left(literal,10),'date')) THEN RETURN 'reference_type'; END IF;
    IF (mode='date' AND length(literal)<>10)
       OR (mode='time' AND literal !~ '^([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$')
       OR (mode='dateTime' AND substring(literal FROM 11) !~ '^T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,3})?Z$')
       OR mode IS NULL THEN RETURN 'reference_type'; END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- Validate changed rows and all incoming edges against the uncommitted proposed state.
-- An operator can also call this for a Universal update under the exclusive global lock.
CREATE FUNCTION fieldmaps_private.validate_library_graph(changed uuid[], creating boolean)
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
END;
$$;

CREATE FUNCTION fieldmaps_private.library_write_access(p_org uuid,p_project uuid,lvl text,site uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF p_project IS NOT NULL AND NOT EXISTS (
    SELECT FROM fieldmaps.projects WHERE id=p_project AND organization_id=p_org
  ) THEN RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown context'; END IF;
  IF lvl IS NULL OR lvl NOT IN ('organization','project','site')
    OR (p_project IS NULL AND lvl<>'organization')
    OR (p_project IS NOT NULL AND fieldmaps_private.has_project_role(p_project,ARRAY['manager']) IS NOT TRUE)
    OR (lvl='organization' AND fieldmaps_private.has_org_role(p_org,ARRAY['owner','admin']) IS NOT TRUE)
  THEN RAISE EXCEPTION USING ERRCODE='FM006', MESSAGE='Write access required'; END IF;
  IF (lvl='site')<>(site IS NOT NULL) THEN
    PERFORM fieldmaps_private.library_invalid('invalid_settings','["site_id"]');
  END IF;
  IF site IS NOT NULL AND NOT EXISTS (SELECT FROM fieldmaps.sites
    WHERE id=site AND project_id=p_project AND organization_id=p_org)
  THEN RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown site'; END IF;
END;
$$;

CREATE FUNCTION fieldmaps_private.create_library_variables(p_org uuid,p_project uuid,items jsonb)
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  lvl text := items#>>'{0,level}';
  site uuid := (items#>>'{0,site_id}')::uuid;
  ids uuid[] := ARRAY[]::uuid[];
  keys text[] := ARRAY[]::text[];
  insertion_order int[] := ARRAY[1];
  i int;
  item jsonb;
  s jsonb;
  edge record;
  ref text;
  idx int;
  existing uuid;
  base jsonb;
BEGIN
  PERFORM fieldmaps_private.lock_library_write(p_org);
  IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 2 THEN
    PERFORM fieldmaps_private.library_invalid('invalid_settings','["items"]');
  END IF;
  PERFORM fieldmaps_private.library_write_access(p_org,p_project,lvl,site);
  FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
    IF item ? 'id' OR item->>'level' IS DISTINCT FROM lvl
      OR (item->>'site_id')::uuid IS DISTINCT FROM site
      OR coalesce(item->>'client_key','') !~ '^[a-z][a-z0-9_]{0,31}$'
      OR item->>'client_key'=ANY(keys) THEN
      PERFORM fieldmaps_private.library_invalid('invalid_settings','["items"]');
    END IF;
    ids := array_append(ids,gen_random_uuid());
    keys := array_append(keys,item->>'client_key');
  END LOOP;
  IF cardinality(ids)=2 THEN insertion_order := ARRAY[1,2]; END IF;
  FOR i IN 1..cardinality(ids) LOOP
    s := items->(i-1)->'settings';
    base := jsonb_build_array('items',i-1,'settings');
    PERFORM fieldmaps_private.check_library_settings(s,base);
    FOR edge IN SELECT * FROM fieldmaps_private.library_edges(s) LOOP
      ref := edge.node->>'question';
      IF left(ref,4)='new:' THEN
        idx := array_position(keys,substring(ref FROM 5));
        IF idx IS NULL THEN
          PERFORM fieldmaps_private.library_invalid('reference_unavailable',base||edge.location||'["question"]');
        END IF;
        IF idx=i OR (i=2 AND insertion_order[1]=2) THEN
          PERFORM fieldmaps_private.library_invalid('reference_cycle',base||edge.location);
        END IF;
        IF i=1 THEN insertion_order := ARRAY[2,1]; END IF;
        s := jsonb_set(s,edge.path||ARRAY['question'],to_jsonb(ids[idx]));
      END IF;
    END LOOP;
    items := jsonb_set(items,ARRAY[(i-1)::text,'settings'],s);
  END LOOP;
  FOREACH i IN ARRAY insertion_order LOOP
    item := items->(i-1);
    SELECT v.id INTO existing FROM fieldmaps.library_variables v WHERE v.level=lvl
      AND v.organization_id=p_org AND v.project_id IS NOT DISTINCT FROM
        (CASE WHEN lvl<>'organization' THEN p_project END)
      AND v.site_id IS NOT DISTINCT FROM site AND v.code=item->>'code';
    IF FOUND THEN
      IF existing=ANY(ids) THEN
        PERFORM fieldmaps_private.library_invalid('duplicate_variable',jsonb_build_array('items',i-1,'code'));
      END IF;
      RAISE EXCEPTION USING ERRCODE='FM014', MESSAGE='Variable code already used',
        DETAIL=jsonb_strip_nulls(jsonb_build_object('code',item->>'code','level',lvl,
          'site_id',site,'existing_variable_id',existing))::text;
    END IF;
    INSERT INTO fieldmaps.library_variables(id,level,organization_id,project_id,site_id,code,group_name,section,settings)
    VALUES(ids[i],lvl,p_org,CASE WHEN lvl<>'organization' THEN p_project END,site,
      item->>'code',item->>'group',item->>'section',item->'settings');
  END LOOP;
  PERFORM fieldmaps_private.validate_library_graph(ids,true);
  RETURN ids;
END;
$$;

CREATE FUNCTION fieldmaps_private.replace_library_variable(
  p_org uuid,p_project uuid,p_id uuid,p_expected_id uuid,p_revision bigint,body jsonb
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE item fieldmaps.library_variables;
BEGIN
  PERFORM fieldmaps_private.lock_library_write(p_org);
  IF p_project IS NULL THEN
    PERFORM fieldmaps_private.library_write_access(p_org,NULL,'organization',NULL);
  ELSE
    PERFORM fieldmaps_private.library_write_access(p_org,p_project,'project',NULL);
  END IF;
  SELECT * INTO item FROM fieldmaps.library_variables v WHERE v.id=p_id AND
    (v.level='universal' OR (v.organization_id=p_org AND (v.level='organization' OR v.project_id=p_project)));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown variable'; END IF;
  PERFORM fieldmaps_private.library_write_access(p_org,p_project,item.level,item.site_id);
  IF p_expected_id IS NULL OR p_revision IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='FM010', MESSAGE='Missing precondition';
  END IF;
  IF item.id<>p_expected_id OR item.revision<>p_revision OR item.revision>=9007199254740991 THEN
    RAISE EXCEPTION USING ERRCODE='FM009', MESSAGE='Changed variable';
  END IF;
  IF (body-ARRAY['settings','group','section'])<>'{}'::jsonb THEN
    PERFORM fieldmaps_private.library_invalid('immutable_field','[]');
  END IF;
  PERFORM fieldmaps_private.check_library_settings(body->'settings','["settings"]');
  UPDATE fieldmaps.library_variables SET settings=body->'settings',group_name=body->>'group',
    section=body->>'section',revision=revision+1,updated_at=clock_timestamp() WHERE id=p_id;
  PERFORM fieldmaps_private.validate_library_graph(ARRAY[p_id],false);
END;
$$;

REVOKE ALL ON FUNCTION fieldmaps_private.library_invalid(text,jsonb),
 fieldmaps_private.library_edges(jsonb),fieldmaps_private.library_options_valid(jsonb),
 fieldmaps_private.check_library_settings(jsonb,jsonb),fieldmaps_private.library_edge_problem(jsonb,jsonb),
 fieldmaps_private.validate_library_graph(uuid[],boolean),fieldmaps_private.library_write_access(uuid,uuid,text,uuid),
 fieldmaps_private.create_library_variables(uuid,uuid,jsonb),
 fieldmaps_private.replace_library_variable(uuid,uuid,uuid,uuid,bigint,jsonb)
 FROM PUBLIC,anon,authenticated,service_role,fieldmaps_api;
GRANT EXECUTE ON FUNCTION fieldmaps_private.create_library_variables(uuid,uuid,jsonb),
 fieldmaps_private.replace_library_variable(uuid,uuid,uuid,uuid,bigint,jsonb) TO fieldmaps_api;
