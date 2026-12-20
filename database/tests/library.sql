-- DB-21 independent fixture scope; all test records roll back with run.sql.
RESET ROLE;
INSERT INTO fieldmaps.organizations(id,name,slug) VALUES ('64000000-0000-4000-8000-000000000001','Library tests','library-tests');
INSERT INTO fieldmaps.projects(id,organization_id,name,code) VALUES ('64000000-0000-4000-8000-000000000002','64000000-0000-4000-8000-000000000001','Library tests','library-tests');
INSERT INTO fieldmaps.sites(id,organization_id,project_id,name,code)
SELECT ('64000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'64000000-0000-4000-8000-000000000001','64000000-0000-4000-8000-000000000002','Site '||n,'site-'||n FROM generate_series(3,4)n;
INSERT INTO auth.users(id) SELECT ('64000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid FROM generate_series(10,14)n;
INSERT INTO fieldmaps.profiles(user_id) SELECT id FROM auth.users WHERE id::text LIKE '64000000%';
INSERT INTO fieldmaps.organization_members(organization_id,user_id,role) VALUES ('64000000-0000-4000-8000-000000000001','64000000-0000-4000-8000-000000000010','owner');
INSERT INTO fieldmaps.project_memberships(organization_id,project_id,user_id,role)
SELECT '64000000-0000-4000-8000-000000000001','64000000-0000-4000-8000-000000000002',('64000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,role
FROM (VALUES(11,'manager'),(12,'viewer'),(13,'observer'))r(n,role);
INSERT INTO fieldmaps.library_variables(id,level,organization_id,project_id,site_id,code,group_name,section,settings)
SELECT ('64000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,level,'64000000-0000-4000-8000-000000000001',
CASE WHEN level<>'organization' THEN '64000000-0000-4000-8000-000000000002'::uuid END,
CASE WHEN level='site' THEN '64000000-0000-4000-8000-000000000003'::uuid END,
'Age1','Synthetic','Child','{"label":"Synthetic","kind":"text","exportColumn":"synthetic","source":"SQL fixture"}'
FROM (VALUES(20,'organization'),(21,'project'),(22,'site'))r(n,level);
SELECT pg_temp.assert_rejected($$INSERT INTO fieldmaps.library_variables(level,code,group_name,section,settings) VALUES ('site','Broken','G','Child','{}')$$,'23514','scope shape enforced');
SELECT pg_temp.assert_rejected($$INSERT INTO fieldmaps.library_variables(level,code,group_name,section,settings) SELECT level,code,group_name,section,settings FROM fieldmaps.library_variables WHERE level='universal' LIMIT 1$$,'23505','Universal code unique');
SET LOCAL ROLE fieldmaps_api;
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000010',true);
SELECT pg_temp.assert_true((SELECT count(*)=13 FROM fieldmaps.library_variables),'owner sees Universal plus own scope');
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000011',true);
SELECT pg_temp.assert_true((SELECT count(*)=13 FROM fieldmaps.library_variables),'manager sees all four levels');
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000012',true);
SELECT pg_temp.assert_true((SELECT count(*)=13 FROM fieldmaps.library_variables),'viewer sees all four levels');
SELECT pg_temp.assert_rejected($$DELETE FROM fieldmaps.library_variables$$,'42501','no API delete grant');
SELECT pg_temp.assert_rejected($$UPDATE fieldmaps.library_variables SET revision=2$$,'42501','no API update grant');
SELECT pg_temp.assert_rejected($$INSERT INTO fieldmaps.library_variables(level,code,group_name,section,settings) VALUES ('universal','No','G','Child','{}')$$,'42501','no API insert grant');
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000013',true);
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM fieldmaps.library_variables),'observer sees no library');
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000014',true);
SELECT pg_temp.assert_true((SELECT count(*)=0 FROM fieldmaps.library_variables),'outsider sees no library');
RESET ROLE;
SELECT pg_temp.assert_true((SELECT count(*)=10 AND bool_and(revision=1) FROM fieldmaps.library_variables WHERE level='universal'), 'local seed replay retains the ten identities and revisions');
SELECT pg_temp.assert_rejected($$INSERT INTO fieldmaps.library_variables(level,organization_id,project_id,code,group_name,section,settings) VALUES ('project','64000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','Wrong','G','Child','{}')$$,'23503','composite FK refuses mismatched ownership');

-- DB-24: reference templates use scoped SELECT and whole-list private mutations.
SELECT pg_temp.assert_true(
  NOT has_table_privilege('fieldmaps_api','fieldmaps.form_templates','INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('fieldmaps_api','fieldmaps.form_template_variables','INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('authenticated','fieldmaps.form_template_variables','SELECT')
  AND NOT has_function_privilege('fieldmaps_api','fieldmaps_private.validate_library_template(uuid,uuid[])','EXECUTE')
  AND NOT has_function_privilege('authenticated','fieldmaps_private.create_library_template(uuid,jsonb)','EXECUTE'),
  'reference templates expose only scoped reads and guarded API functions');
SET LOCAL ROLE fieldmaps_api;
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000010',true);
SELECT fieldmaps_private.create_library_template(
  '64000000-0000-4000-8000-000000000001',
  '{"name":"Fictional recipe","description":"","round":"standard",
    "variable_ids":["64000000-0000-4000-8000-000000000020"]}') AS template_id \gset
SELECT pg_temp.assert_true(
  (SELECT revision=1 AND level='organization' FROM fieldmaps.form_templates WHERE id=:'template_id')
  AND (SELECT position=0 AND variable_id='64000000-0000-4000-8000-000000000020'
    FROM fieldmaps.form_template_variables WHERE template_id=:'template_id'),
  'private template creation stores only ordered variable references');
SELECT pg_temp.assert_rejected($$SELECT fieldmaps_private.create_library_template(
  '64000000-0000-4000-8000-000000000001',
  '{"name":"Invalid","description":"","round":"standard",
    "variable_ids":["64000000-0000-4000-8000-000000000021"]}')$$,'FM012','project references refused');
SELECT pg_temp.assert_rejected($$SELECT fieldmaps_private.create_library_template(
  '64000000-0000-4000-8000-000000000001',
  '{"name":"Invalid","description":"","round":"standard",
    "variable_ids":["64000000-0000-4000-8000-000000000020","64000000-0000-4000-8000-000000000020"]}')$$,
  'FM012','duplicate references refused by private mutation');
SELECT pg_temp.assert_rejected($$SELECT fieldmaps_private.delete_library_variable(
  '64000000-0000-4000-8000-000000000001',NULL,'64000000-0000-4000-8000-000000000020',
  '64000000-0000-4000-8000-000000000020',1)$$,'FM011','template references block variable delete');
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000011',true);
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM fieldmaps.form_template_variables
  WHERE template_id=:'template_id'),'project manager reads organization template items');
SELECT pg_temp.assert_rejected($$SELECT fieldmaps_private.create_library_template(
  '64000000-0000-4000-8000-000000000001',
  '{"name":"Forbidden","description":"","round":"standard",
    "variable_ids":["64000000-0000-4000-8000-000000000020"]}')$$,'FM006','manager cannot author organization template');
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000013',true);
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM fieldmaps.form_templates WHERE id=:'template_id')
  AND NOT EXISTS(SELECT FROM fieldmaps.form_template_variables WHERE template_id=:'template_id'),
  'observer sees neither template nor items');
SELECT set_config('fieldmaps.user_id','64000000-0000-4000-8000-000000000010',true);
SELECT fieldmaps_private.delete_library_template('64000000-0000-4000-8000-000000000001',
  :'template_id',:'template_id',1);
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM fieldmaps.form_template_variables WHERE template_id=:'template_id'),
  'template deletion cascades only its references');
RESET ROLE;
