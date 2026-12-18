-- DB-23. Every future variable/template writer must participate in this lock order.
CREATE FUNCTION fieldmaps_private.lock_library_write(p_org uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='Library writes require fresh snapshots';
  END IF;
  -- Separate advisory key space from single-bigint membership locks.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(20261216, 1);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_org::text, 0));
  PERFORM fieldmaps_private.assert_active_user();
END;
$$;
REVOKE ALL ON FUNCTION fieldmaps_private.lock_library_write(uuid)
  FROM PUBLIC, anon, authenticated, service_role, fieldmaps_api;

CREATE FUNCTION fieldmaps_private.delete_library_variable(
  p_org uuid, p_project uuid, p_id uuid, p_expected_id uuid, p_revision bigint
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  item fieldmaps.library_variables%ROWTYPE;
  blockers jsonb;
BEGIN
  PERFORM fieldmaps_private.lock_library_write(p_org);
  IF p_project IS NOT NULL AND NOT EXISTS (
    SELECT FROM fieldmaps.projects WHERE id=p_project AND organization_id=p_org
  ) THEN
    RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown context';
  END IF;
  IF (p_project IS NULL AND fieldmaps_private.has_org_role(p_org,ARRAY['owner','admin']) IS NOT TRUE)
    OR (p_project IS NOT NULL AND fieldmaps_private.has_project_role(p_project,ARRAY['manager']) IS NOT TRUE) THEN
    RAISE EXCEPTION USING ERRCODE='FM006', MESSAGE='Write access required';
  END IF;

  SELECT * INTO item FROM fieldmaps.library_variables v WHERE v.id=p_id AND
    (v.level='universal' OR (v.organization_id=p_org AND (v.level='organization' OR v.project_id=p_project)));
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='FM007', MESSAGE='Unknown variable';
  END IF;
  IF item.level='universal' OR (item.level='organization' AND
      fieldmaps_private.has_org_role(p_org,ARRAY['owner','admin']) IS NOT TRUE) THEN
    RAISE EXCEPTION USING ERRCODE='FM006', MESSAGE='Variable is read only';
  END IF;
  IF p_expected_id IS NULL OR p_revision IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='FM010', MESSAGE='Missing precondition';
  END IF;
  IF item.id <> p_expected_id OR item.revision <> p_revision THEN
    RAISE EXCEPTION USING ERRCODE='FM009', MESSAGE='Changed variable';
  END IF;

  -- Do not narrow an organization variable's blockers to the current project.
  SELECT jsonb_agg(jsonb_build_object(
      'id',v.id,'level',v.level,'code',v.code,'label',v.settings->>'label',
      'organization_id',v.organization_id,'project_id',v.project_id,'site_id',v.site_id)
      ORDER BY v.code,v.id)
  INTO blockers FROM fieldmaps.library_variables v
  WHERE v.organization_id=p_org AND (item.level='organization' OR v.project_id=item.project_id)
    AND (jsonb_path_exists(v.settings,'$.dependsOn.**.question ? (@ == $target)',
            jsonb_build_object('target',p_id::text))
         OR v.settings->'dynamicFrom'->>'question'=p_id::text);
  IF blockers IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='FM011', MESSAGE='Variable in use',
      DETAIL=jsonb_build_object('variables',blockers,'templates','[]'::jsonb)::text;
  END IF;
  DELETE FROM fieldmaps.library_variables WHERE id=item.id;
END;
$$;
REVOKE ALL ON FUNCTION fieldmaps_private.delete_library_variable(uuid,uuid,uuid,uuid,bigint)
  FROM PUBLIC, anon, authenticated, service_role, fieldmaps_api;
GRANT EXECUTE ON FUNCTION fieldmaps_private.delete_library_variable(uuid,uuid,uuid,uuid,bigint)
  TO fieldmaps_api;
