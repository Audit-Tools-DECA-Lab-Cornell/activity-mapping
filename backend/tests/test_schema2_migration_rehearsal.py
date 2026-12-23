"""Real PostgreSQL migration acceptance on newly created, isolated Docker containers only."""

import itertools
import os
import re
import subprocess
import time
from collections.abc import Iterator
from pathlib import Path
from shutil import which
from typing import cast

import pytest
from pydantic import JsonValue, TypeAdapter

from fieldmaps_api import form_schema3_bundle as schema3
from fieldmaps_api.form_schema_preflight import PreflightReport
from fieldmaps_api.form_schema_upgrade import (
    MIGRATION,
    VERSION,
    application_sql,
    psql,
    run,
    snapshot_report,
)

ROOT = Path(__file__).resolve().parents[2]
pytestmark = pytest.mark.integration
_CONTAINER_SEQUENCE = itertools.count()


def docker(*args: str) -> str:
    executable = which("docker")
    if executable is None:
        message = "Docker executable is required for the isolated rehearsal"
        raise FileNotFoundError(message)
    result = subprocess.run(  # noqa: S603 - all arguments are test-owned literals/container IDs
        [executable, *args], check=True, capture_output=True, text=True, timeout=120
    )
    return result.stdout.strip()


@pytest.fixture
def schema2_container() -> Iterator[str]:
    """No existing stack, credentials, TCP port, volume or configuration is used."""
    # Each test gets its own name: `docker stop` returns before `--rm` has removed the previous
    # container, so reusing one name per process made the next `docker run` fail (exit 125).
    container = f"decamark-schema2-{os.getpid()}{next(_CONTAINER_SEQUENCE):04d}"
    identity = docker(
        "run",
        "--rm",
        "--pull",
        "never",
        "-d",
        "--name",
        container,
        "--user",
        "postgres",
        "--tmpfs",
        "/tmp",  # noqa: S108 - socket inside a new, isolated test container
        "--entrypoint",
        "sh",
        os.getenv("DECAMARK_REHEARSAL_IMAGE", "public.ecr.aws/supabase/postgres:17.6.1.171"),
        "-c",
        "initdb -D /tmp/schema2-db -A trust >/tmp/init.log && "
        "exec postgres -D /tmp/schema2-db -c shared_preload_libraries=pg_cron "
        "-c cron.database_name=postgres -c listen_addresses= -k /tmp",
    )
    try:
        for attempt in range(30):
            try:
                psql(container, "SELECT 1;")
                break
            except subprocess.CalledProcessError:
                if attempt == 29:
                    raise
                time.sleep(1)
        psql(container, (ROOT / "database/tests/zone-bootstrap.sql").read_text())
        for path in sorted((ROOT / "supabase/migrations").glob("*.sql")):
            if path.name.startswith(VERSION):
                break
            psql(container, path.read_text())
        psql(
            container,
            """
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations
(version text PRIMARY KEY, statements text[], name text);
""",
        )
        yield container
    finally:
        docker("stop", identity)


def protected_state(container: str) -> str:
    return psql(
        container,
        """
SELECT jsonb_build_object(
 'rows',(SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM fieldmaps.form_versions f),
 'default',(SELECT pg_get_expr(adbin,adrelid) FROM pg_attrdef d JOIN pg_attribute a
   ON a.attrelid=d.adrelid AND a.attnum=d.adnum
   WHERE d.adrelid='fieldmaps.form_versions'::regclass AND a.attname='schema_version'),
 'triggers',(SELECT jsonb_agg(jsonb_build_array(tgname,tgenabled) ORDER BY tgname)
   FROM pg_trigger WHERE tgrelid='fieldmaps.form_versions'::regclass),
 'history',(SELECT jsonb_agg(to_jsonb(h)) FROM supabase_migrations.schema_migrations h));
""",
    )


@pytest.mark.parametrize(
    "failure", ["legacy", "new-property", "stale-report", "history-conflict", "missing-report"]
)
def test_schema2_refusal_preserves_all_rows_default_trigger_and_history(
    schema2_container: str, failure: str
) -> None:
    # Given an untouched canonical baseline, add only the named synthetic rejection condition.
    container = schema2_container
    source = MIGRATION.read_text()
    report = snapshot_report(container)
    mutations = {
        "missing-report": (
            "UPDATE fieldmaps.form_versions SET definition="
            "jsonb_set(definition,'{title}','\"No external report fixture\"');"
        ),
        "legacy": "UPDATE fieldmaps.form_versions SET definition='{\"fields\":[]}'::jsonb;",
        "new-property": (
            "UPDATE fieldmaps.form_versions SET definition=definition || "
            '\'{"columnNaming":"questionId"}\';'
        ),
        "stale-report": (
            "UPDATE fieldmaps.form_versions SET definition="
            "jsonb_set(definition,'{title}','\"Stale report fixture\"');"
        ),
        "history-conflict": (
            "INSERT INTO supabase_migrations.schema_migrations(version) VALUES ('20261024090000');"
        ),
    }
    psql(
        container,
        "ALTER TABLE fieldmaps.form_versions DISABLE TRIGGER immutable_form_version;"
        + mutations[failure]
        + "ALTER TABLE fieldmaps.form_versions ENABLE TRIGGER immutable_form_version;",
    )
    before = protected_state(container)
    # When the operational helper or its already-bound report is applied.
    if failure in {"missing-report", "legacy"}:
        with pytest.raises(subprocess.CalledProcessError):
            psql(container, source)
    elif failure in {"stale-report", "history-conflict"}:
        with pytest.raises(subprocess.CalledProcessError):
            psql(container, application_sql(report, source))
    else:
        with pytest.raises(ValueError, match=r"validation error|formerly ignored"):
            run("apply-local", container)
    # Then all protected state is exactly unchanged by refusal.
    assert protected_state(container) == before


@pytest.mark.parametrize("empty", [False, True])
def test_schema2_upgrades_canonical_or_empty_rows_and_tracks_exact_source(
    schema2_container: str, *, empty: bool
) -> None:
    # Given either the actual canonical baseline or an explicitly empty disposable fixture.
    container = schema2_container
    if empty:
        psql(container, "TRUNCATE fieldmaps.form_versions CASCADE;")
    before = psql(
        container,
        "SELECT coalesce(jsonb_agg(to_jsonb(f)-'schema_version' ORDER BY id),'[]') "
        "FROM fieldmaps.form_versions f;",
    )
    # When the executable operation runs real Python validation and the migration in one session.
    run("apply-local", container)
    # Then definitions/IDs/revisions survive and rows/default/trigger/history upgrade.
    after = psql(
        container,
        "SELECT coalesce(jsonb_agg(to_jsonb(f)-'schema_version' ORDER BY id),'[]') "
        "FROM fieldmaps.form_versions f;",
    )
    assert after == before
    assert (
        psql(container, "SELECT count(*) FROM fieldmaps.form_versions WHERE schema_version<>2;")
        == "0"
    )
    assert (
        psql(
            container,
            "SELECT pg_get_expr(adbin,adrelid) FROM pg_attrdef d JOIN pg_attribute a "
            "ON a.attrelid=d.adrelid AND a.attnum=d.adnum "
            "WHERE d.adrelid='fieldmaps.form_versions'::regclass AND a.attname='schema_version';",
        )
        == "2"
    )
    assert (
        psql(
            container,
            "SELECT tgenabled FROM pg_trigger "
            "WHERE tgrelid='fieldmaps.form_versions'::regclass "
            "AND tgname='immutable_form_version';",
        )
        == "O"
    )
    assert (
        psql(
            container,
            "SELECT statements[1] FROM supabase_migrations.schema_migrations "
            "WHERE version='20261024090000';",
        )
        == MIGRATION.read_text().strip()
    )


@pytest.mark.parametrize("empty", [False, True])
def test_ordinary_source_matches_genuine_baseline_or_empty_preflight_without_guc(
    schema2_container: str, *, empty: bool
) -> None:
    # Given the untouched actual baseline (or a new empty table), validate its real report.
    container = schema2_container
    if empty:
        psql(container, "TRUNCATE fieldmaps.form_versions CASCADE;")
    actual = snapshot_report(container)
    source = MIGRATION.read_text()
    embedded = [
        PreflightReport.model_validate_json(match.group(1))
        for match in re.finditer(r"report := '(\{.*?\})'::jsonb;", source, re.DOTALL)
    ]
    assert actual in embedded
    # When an ordinary migration session executes the source with no external report/GUC.
    psql(container, source)
    # Then the real baseline/empty transition succeeds with its immutability trigger intact.
    state = TypeAdapter[dict[str, JsonValue]](dict[str, JsonValue]).validate_json(
        protected_state(container)
    )
    assert state["default"] == "2"
    assert (
        psql(container, "SELECT count(*) FROM fieldmaps.form_versions WHERE schema_version<>2;")
        == "0"
    )
    triggers = state["triggers"]
    assert isinstance(triggers, list)
    assert ["immutable_form_version", "O"] in triggers


def test_empty_future_schema_default_is_never_downgraded(schema2_container: str) -> None:
    # Given an empty disposable table already advertising a future schema default.
    container = schema2_container
    psql(
        container,
        "TRUNCATE fieldmaps.form_versions CASCADE; "
        "ALTER TABLE fieldmaps.form_versions ALTER COLUMN schema_version SET DEFAULT 3;",
    )
    before = protected_state(container)
    # When schema2 is attempted with a genuinely valid empty preflight report.
    with pytest.raises(subprocess.CalledProcessError):
        run("apply-local", container)
    # Then the named default guard rejects it, leaving default3 and all protected state intact.
    assert protected_state(container) == before


@pytest.fixture
def schema3_container(schema2_container: str) -> str:
    run("apply-local", schema2_container)
    for path in sorted((ROOT / "supabase/migrations").glob("*.sql")):
        if VERSION < path.name.split("_", 1)[0] < schema3.MIGRATION.name.split("_", 1)[0]:
            psql(schema2_container, path.read_text())
    return schema2_container


_SCHEMA3_SNAPSHOT = (ROOT / "database/form-schema3-snapshot.sql").read_text()
_SCHEMA3_PROTECTED = """
SELECT jsonb_build_object(
 'forms',(SELECT jsonb_agg(to_jsonb(f)-'schema_version' ORDER BY id)
   FROM fieldmaps.form_versions f),
 'templates',(SELECT jsonb_agg(to_jsonb(t)-'schema_version' ORDER BY code)
   FROM fieldmaps.form_templates t),
 'packages',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM fieldmaps.site_packages p),
 'observations',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM fieldmaps.observations o),
 'zone_state',(SELECT jsonb_agg(to_jsonb(z) ORDER BY site_id) FROM fieldmaps.site_zone_state z));
"""


def test_schema3_migrates_all_rows_without_rewriting_records(schema3_container: str) -> None:
    """Exercise the prepared transaction with a real schema 2 draft and recorded answer."""
    container = schema3_container
    source = schema3.MIGRATION.read_text()
    canonical = schema3.preflight(psql(container, _SCHEMA3_SNAPSHOT).encode())
    embedded = re.search(r"proof := '(\{.*?\})'::jsonb;", source, re.DOTALL)
    assert embedded is not None
    assert canonical == schema3.PreflightReport.model_validate_json(embedded.group(1))
    psql(
        container,
        """
INSERT INTO fieldmaps.form_versions (id, organization_id, project_id, code, definition, revision)
SELECT '10000000-0000-4000-8000-000000000199', organization_id, project_id, 'age-draft-v1',
 jsonb_build_object('version','age-draft-v1','status','draft','title','Age draft',
  'summary','Schema cutover fixture','source','Schema cutover fixture','inclusion','All',
  'questions',jsonb_build_array(jsonb_build_object('id','Child_AgeRange','code','Age1',
   'exportColumn','Child_AgeRange','act','Record','label','Age','kind','one',
   'required',true,'source','WEB-73 free-text provenance',
   'options',jsonb_build_array(jsonb_build_object('code','child','label','Child'))))), 12
FROM fieldmaps.form_versions WHERE code='training-v1';
INSERT INTO fieldmaps.observations (id, organization_id, project_id, site_id, form_version_id,
 observer_code, observed_at, answers, created_by, upload_hash, package_id, zone_id,
 round_type, placement_source)
VALUES ('10000000-0000-4000-8000-000000000198','10000000-0000-4000-8000-000000000101',
 '10000000-0000-4000-8000-000000000102','10000000-0000-4000-8000-000000000103',
 '10000000-0000-4000-8000-000000000105','T1',now(),'{"weather":["full_sun"]}',
 '10000000-0000-4000-8000-0000000001ff',repeat('b',64),
 '10000000-0000-4000-8000-000000000106','10000000-0000-4000-8000-000000000107',
 'inventory','zone');
""",
    )
    report = schema3.preflight(psql(container, _SCHEMA3_SNAPSHOT).encode())
    before = psql(container, _SCHEMA3_PROTECTED)
    psql(container, schema3.application_sql(report, source))
    assert psql(container, _SCHEMA3_PROTECTED) == before
    assert (
        psql(
            container,
            """
SELECT array_agg(DISTINCT schema_version) FROM (
 SELECT schema_version FROM fieldmaps.form_versions
 UNION ALL SELECT schema_version FROM fieldmaps.form_templates
) stored;
""",
        )
        == "{3}"
    )
    assert (
        psql(
            container,
            """
SELECT array_agg(column_default ORDER BY table_name) FROM information_schema.columns
WHERE table_schema='fieldmaps' AND table_name IN ('form_versions','form_templates')
 AND column_name='schema_version';
""",
        )
        == "{3,3}"
    )
    for change in ("schema_version=2", "definition='{}'", "revision=99"):
        statement = f"UPDATE fieldmaps.form_versions SET {change} WHERE code='training-v1';"  # noqa: S608
        with pytest.raises(subprocess.CalledProcessError) as rejected:
            psql(container, statement)
        assert "Published form versions are immutable" in cast("str", rejected.value.stderr)
    assert (
        psql(
            container,
            """
SELECT statements[1] FROM supabase_migrations.schema_migrations WHERE name='form_schema3';
""",
        )
        == source.strip()
    )


def test_schema3_blocks_stale_proofs_and_diagnoses_raw_keys(schema3_container: str) -> None:
    container = schema3_container
    source = schema3.MIGRATION.read_text()
    original_report = schema3.preflight(psql(container, _SCHEMA3_SNAPSHOT).encode())

    psql(
        container,
        "UPDATE fieldmaps.form_templates SET schema_version=4 WHERE code='zone-inventory';",
    )
    mixed_versions = psql(container, _SCHEMA3_SNAPSHOT)
    with pytest.raises(ValueError, match="template zone-inventory: requires schema version 2"):
        schema3.preflight(mixed_versions.encode())
    with pytest.raises(subprocess.CalledProcessError) as rejected:
        psql(container, schema3.application_sql(original_report, source))
    assert "Every stored form and template must be at schema 2" in cast(
        "str", rejected.value.stderr
    )
    assert psql(container, _SCHEMA3_SNAPSHOT) == mixed_versions
    psql(
        container,
        "UPDATE fieldmaps.form_templates SET schema_version=2 WHERE code='zone-inventory';",
    )

    for statement in (
        (
            "UPDATE fieldmaps.form_templates SET definition=definition || "
            """'{"extra":{"description":"stale"}}' WHERE code='zone-inventory';"""
        ),
        "DELETE FROM fieldmaps.form_templates WHERE code='zone-inventory';",
    ):
        psql(container, statement)
        before = psql(container, _SCHEMA3_SNAPSHOT)
        with pytest.raises(subprocess.CalledProcessError) as rejected:
            psql(container, schema3.application_sql(original_report, source))
        assert "missing, stale or incomplete" in cast("str", rejected.value.stderr)
        assert psql(container, _SCHEMA3_SNAPSHOT) == before

    psql(
        container,
        """
UPDATE fieldmaps.form_templates SET definition=definition ||
 '{"unknown~/":[{"librarySource":null}],"librarySource":"malformed"}'
WHERE code='behaviour-mapping';
ALTER TABLE fieldmaps.form_versions DISABLE TRIGGER immutable_form_version;
UPDATE fieldmaps.form_versions SET definition=jsonb_set(definition, '{questions,0,librarySource}',
 '{"variableId":"123e4567-e89b-42d3-a456-426614174000","level":"universal","code":"Age1",
   "copiedRevision":1,"copiedAt":"2026-11-12T15:00:00Z","edited":false}')
WHERE code='training-v1';
ALTER TABLE fieldmaps.form_versions ENABLE TRIGGER immutable_form_version;
""",
    )
    before = psql(container, _SCHEMA3_SNAPSHOT)
    with pytest.raises(ValueError, match="reserved librarySource key") as refused:
        schema3.preflight(before.encode())
    with pytest.raises(subprocess.CalledProcessError) as rejected:
        psql(container, schema3.application_sql(original_report, source))
    for diagnostic in (
        "10000000-0000-4000-8000-000000000104: /questions/0/librarySource",
        "behaviour-mapping: /unknown~0~1/0/librarySource",
        "behaviour-mapping: /librarySource",
    ):
        assert diagnostic in cast("str", rejected.value.stderr)
        assert diagnostic.replace(": /", ": reserved librarySource key at /") in str(refused.value)
    assert psql(container, _SCHEMA3_SNAPSHOT) == before


def test_reference_template_migration_guards_legacy_replacement(schema3_container: str) -> None:
    """A changed starter blocks the template-only replacement before any data is removed."""
    container = schema3_container
    psql(container, schema3.MIGRATION.read_text())
    migration = ROOT / "supabase/migrations/20261219100000_library_reference_templates.sql"
    for path in sorted((ROOT / "supabase/migrations").glob("*.sql")):
        if schema3.MIGRATION.name < path.name < migration.name:
            psql(container, "BEGIN;\n" + path.read_text() + "\nCOMMIT;")
    original = psql(
        container,
        """
        SELECT jsonb_build_object(
          'forms',(SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM fieldmaps.form_versions f),
          'packages',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM fieldmaps.site_packages p),
          'observations',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM fieldmaps.observations o)
        );
    """,
    )
    psql(
        container,
        "UPDATE fieldmaps.form_templates SET title='Changed' WHERE code='zone-inventory';",
    )
    statement = "BEGIN;\n" + migration.read_text() + "\nCOMMIT;"
    with pytest.raises(subprocess.CalledProcessError) as exc:
        psql(container, statement)
    assert "Unexpected legacy template" in cast("str", exc.value.stderr)
    assert psql(container, "SELECT count(*) FROM fieldmaps.form_templates;") == "2"
    assert (
        psql(container, "SELECT title FROM fieldmaps.form_templates WHERE code='zone-inventory';")
        == "Changed"
    )
    psql(
        container,
        "UPDATE fieldmaps.form_templates SET title='Zone inventory' WHERE code='zone-inventory';",
    )
    psql(container, statement)
    assert psql(container, "SELECT count(*) FROM fieldmaps.form_templates;") == "0"
    assert (
        psql(container, "SELECT to_regclass('fieldmaps.form_template_variables') IS NOT NULL;")
        == "t"
    )
    assert (
        psql(
            container,
            """
        SELECT jsonb_build_object(
          'forms',(SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM fieldmaps.form_versions f),
          'packages',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM fieldmaps.site_packages p),
          'observations',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM fieldmaps.observations o)
        );
    """,
        )
        == original
    )
