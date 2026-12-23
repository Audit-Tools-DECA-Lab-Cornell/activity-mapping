"""Library operations against real restricted-role transactions; including atomic authoring."""

import json
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from uuid import UUID, uuid4

import anyio
import pytest
from fastapi.testclient import TestClient
from pydantic import JsonValue, TypeAdapter
from sqlalchemy import event, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.sql.elements import TextClause

from fieldmaps_api.errors import ErrorEnvelope, StorageUnavailableError
from fieldmaps_api.form_schemas import FormVersionDetail
from fieldmaps_api.library_schemas import Library, LibraryBlockers, VariablesCreated, VariableUsage
from fieldmaps_api.queries import library as library_sql
from tests.local_database import admin_sql, connection_url
from tests.signing import Signer
from tests.tenant_fixtures import Tenant, cleanup_tenant, create_tenant, sign_in

pytestmark = pytest.mark.integration
DOC = TypeAdapter(dict[str, JsonValue])


@dataclass(frozen=True)
class Scope:
    tenant: Tenant
    org_var: UUID
    project_var: UUID
    site_var: UUID
    dependent: UUID

    @property
    def url(self) -> str:
        return f"/v1/projects/{self.tenant.project}/library/variables"


@pytest.fixture
def scope(api_client: TestClient, signer: Signer) -> Iterator[Scope]:
    t = Tenant.new()
    create_tenant(t)
    result = Scope(t, uuid4(), uuid4(), uuid4(), uuid4())
    rows: list[dict[str, JsonValue]] = []
    for level, identity in [
        ("organization", result.org_var),
        ("project", result.project_var),
        ("site", result.site_var),
        ("site", result.dependent),
    ]:
        settings: dict[str, JsonValue] = {
            "label": "Synthetic variable",
            "exportColumn": "synthetic",
            "kind": "text",
            "hint": "Full settings",
            "maxLength": 100,
            "source": "API test fixture",
        }
        if identity == result.dependent:
            settings["dependsOn"] = {
                "kind": "all",
                "of": [{"kind": "answered", "question": str(result.org_var)}],
            }
        rows.append(
            {
                "id": str(identity),
                "level": level,
                "organization_id": str(t.org),
                "project_id": str(t.project) if level != "organization" else None,
                "site_id": str(t.site) if level == "site" else None,
                "code": "Dependent1" if identity == result.dependent else "Age1",
                "group_name": "Synthetic",
                "section": "Child",
                "settings": settings,
            }
        )
    admin_sql(
        "INSERT INTO "
        "fieldmaps.library_variables(id,level,organization_id,project_id,site_id,code,group_name,section,settings) "  # noqa: E501 - SQL column list
        "SELECT "
        "id,level,organization_id,project_id,site_id,code,group_name,section,settings "
        "FROM jsonb_to_recordset(:'rows') x(id uuid,level text,organization_id "
        "uuid,project_id uuid,site_id uuid,code text,group_name text,section "
        "text,settings jsonb);",
        f"rows={json.dumps(rows)}",
    )
    sign_in(api_client, signer, t.users["manager"])
    try:
        yield result
    finally:
        admin_sql(
            "DELETE FROM fieldmaps.library_variables WHERE organization_id=:'org';", f"org={t.org}"
        )
        cleanup_tenant(t)


def read_library(client: TestClient, url: str) -> Library:
    response = client.get(url)
    assert response.status_code == 200, response.text
    document = DOC.validate_json(response.content)
    variables = document["variables"]
    assert isinstance(variables, list)
    for entry in variables:
        assert isinstance(entry, dict)
        variable = entry["variable"]
        assert isinstance(variable, dict)
        assert variable.pop("etag")
    return Library.model_validate(document)


@pytest.mark.parametrize(
    "case",
    [
        ("owner", 200, 200),
        ("admin", 200, 200),
        ("manager", 200, 403),
        ("viewer", 200, 403),
        ("observer", 403, 403),
        ("member", 404, 403),
    ],
)
def test_read_roles(
    api_client: TestClient,
    signer: Signer,
    scope: Scope,
    case: tuple[str, int, int],
) -> None:
    role, project_status, org_status = case
    sign_in(api_client, signer, scope.tenant.users[role])
    assert api_client.get(scope.url).status_code == project_status
    assert (
        api_client.get(f"/v1/orgs/{scope.tenant.org}/library/variables").status_code == org_status
    )


def test_full_library_and_no_shadowing(
    api_client: TestClient, signer: Signer, scope: Scope
) -> None:
    data = read_library(api_client, scope.url)
    assert len(data.variables) == 14
    assert len([x for x in data.variables if x.variable.code == "Age1"]) == 4
    assert {x.variable.level for x in data.variables} == {
        "universal",
        "organization",
        "project",
        "site",
    }
    assert all(x.used_in_forms == 0 for x in data.variables)
    assert next(x for x in data.variables if x.variable.id == scope.org_var).can_edit is False
    own = next(x for x in data.variables if x.variable.id == scope.site_var)
    assert own.can_edit
    assert own.variable.settings.max_length == 100
    admin_sql(
        "INSERT INTO fieldmaps.sites(id,organization_id,project_id,name,code) VALUES "
        "(:'id',:'org',:'project','Empty','empty');",
        f"id={uuid4()}",
        f"org={scope.tenant.org}",
        f"project={scope.tenant.project}",
    )
    assert len(read_library(api_client, scope.url).sites) == 2
    sign_in(api_client, signer, scope.tenant.users["owner"])
    org = read_library(api_client, f"/v1/orgs/{scope.tenant.org}/library/variables")
    assert len(org.variables) == 11
    assert org.sites == []
    assert next(
        x for x in read_library(api_client, scope.url).variables if x.variable.id == scope.org_var
    ).can_edit


def test_usage_is_distinct_forms_and_readable_versions(
    api_client: TestClient, signer: Signer, scope: Scope
) -> None:
    url = f"{scope.url}/{scope.org_var}"
    before = api_client.get(url)
    tag = {
        "variableId": str(scope.org_var),
        "level": "organization",
        "code": "Age1",
        "copiedRevision": 1,
        "copiedAt": "2026-12-01T14:20:00.100Z",
        "edited": False,
    }
    questions = json.dumps([{"id": "a", "librarySource": tag}, {"id": "b", "librarySource": tag}])
    # Two schema 3 drafts have the same tag twice.
    admin_sql(
        "INSERT INTO "
        "fieldmaps.form_versions(id,organization_id,project_id,form_id,code,version,state,definition) "  # noqa: E501 - SQL column list
        " "
        "SELECT "
        "gen_random_uuid(),organization_id,project_id,form_id,'library-fixture-'||n,n,'draft',"
        "jsonb_build_object('title','Fixture version','questions',:'questions'::jsonb) "
        "FROM fieldmaps.form_versions CROSS JOIN generate_series(2,3)n WHERE id=:'form';",
        f"questions={questions}",
        f"form={scope.tenant.form}",
    )
    related = uuid4()
    admin_sql(
        "INSERT INTO fieldmaps.forms(id,organization_id,project_id,code,name) "
        "VALUES (:'related',:'org',:'project','related','Related form'),"
        "(:'legacy',:'org',:'project','legacy','Legacy form'),"
        "(:'same_code',:'org',:'project','same-code','Same variable code'); "
        "INSERT INTO fieldmaps.form_versions(id,organization_id,project_id,form_id,"
        "code,version,state,published_at,definition,schema_version) SELECT "
        "gen_random_uuid(),:'org',"
        ":'project',CASE WHEN n=4 THEN :'legacy'::uuid ELSE :'related'::uuid END,"
        "'related-'||n,n,CASE WHEN n IN (1,4) THEN 'published' ELSE 'retired' END,"
        "now(),jsonb_build_object('title','Related version','questions',:'questions'::jsonb),"
        "CASE WHEN n>=3 THEN 2 ELSE 3 END "
        "FROM generate_series(1,4)n; "
        "INSERT INTO fieldmaps.form_versions(id,organization_id,project_id,form_id,"
        "code,version,state,published_at,definition,schema_version) VALUES "
        "(gen_random_uuid(),:'org',:'project',:'same_code','same-code-v1',1,'published',"
        "now(),jsonb_build_object('title','Same display code','questions',"
        ":'same_code_questions'::jsonb),3);",
        f"related={related}",
        f"same_code={uuid4()}",
        "same_code_questions="
        + json.dumps(
            [
                {
                    "id": "a",
                    "librarySource": {
                        **tag,
                        "level": "project",
                        "variableId": str(scope.project_var),
                    },
                }
            ]
        ),
        f"legacy={uuid4()}",
        f"org={scope.tenant.org}",
        f"project={scope.tenant.project}",
        f"questions={questions}",
    )
    usage = VariableUsage.model_validate_json(api_client.get(url + "/usage").content)
    assert usage.used_in_forms == 2
    assert len(usage.forms) == 2
    assert all(len(form.versions) == 2 for form in usage.forms)
    assert {version.version_code for form in usage.forms for version in form.versions} == {
        "library-fixture-2",
        "library-fixture-3",
        "related-1",
        "related-2",
    }
    assert usage.templates == []
    assert [x.id for x in usage.dependent_variables] == [scope.dependent]
    library = {entry.variable.id: entry for entry in read_library(api_client, scope.url).variables}
    assert library[scope.org_var].variable.code == library[scope.project_var].variable.code
    assert library[scope.org_var].used_in_forms == 2
    assert library[scope.project_var].used_in_forms == 1
    same_code_usage = VariableUsage.model_validate_json(
        api_client.get(f"{scope.url}/{scope.project_var}/usage").content
    )
    assert same_code_usage.used_in_forms == 1
    assert [
        version.version_code for form in same_code_usage.forms for version in form.versions
    ] == ["same-code-v1"]
    after = api_client.get(url)
    assert after.headers["etag"] == before.headers["etag"]
    assert after.content == before.content
    assert after.headers["cache-control"] == "private, no-store"
    sign_in(api_client, signer, scope.tenant.users["viewer"])
    assert (
        VariableUsage.model_validate_json(api_client.get(url + "/usage").content).used_in_forms == 1
    )


def test_scope_denial_revocation_and_read_failures(
    api_client: TestClient, scope: Scope, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = Tenant.new()
    create_tenant(other)
    try:
        foreign = uuid4()
        admin_sql(
            "INSERT INTO "
            "fieldmaps.library_variables(id,level,organization_id,code,group_name,section,settings) "  # noqa: E501 - SQL column list
            "VALUES "
            '(:\'id\',\'organization\',:\'org\',\'Secret1\',\'Secret\',\'Child\',\'{"label":"Secret","kind":"text","exportColumn":"secret","source":"fixture"}\');',
            f"id={foreign}",
            f"org={other.org}",
        )
        child = create_item("foreign", dependsOn={"kind": "answered", "question": str(foreign)})
        refused = api_client.post(scope.url, json={"items": [child]})
        assert refused.status_code == 422
        assert "reference_unavailable" in refused.text
        assert "Secret" not in refused.text
        assert str(foreign) not in refused.text
        assert api_client.put(f"{scope.url}/{foreign}", json=replacement()).status_code == 404
        for suffix in ["", "/usage"]:
            response = api_client.get(f"{scope.url}/{foreign}{suffix}")
            assert response.status_code == 404
            assert "Secret" not in response.text
        assert api_client.get(f"/v1/projects/{other.project}/library/variables").status_code == 404
    finally:
        admin_sql(
            "DELETE FROM fieldmaps.library_variables WHERE organization_id=:'org';",
            f"org={other.org}",
        )
        cleanup_tenant(other)
    assert api_client.get(scope.url + "?q=age").status_code == 422
    assert api_client.post(scope.url, json={}).status_code == 422

    async def failed(*_args: object, **_kwargs: object) -> Library:
        raise StorageUnavailableError

    monkeypatch.setattr("fieldmaps_api.repositories.library.read", failed)
    assert api_client.get(scope.url).status_code == 503
    monkeypatch.undo()
    admin_sql(
        "DELETE FROM fieldmaps.project_memberships WHERE user_id=:'user' AND "
        "project_id=:'project';",
        f"user={scope.tenant.users['manager']}",
        f"project={scope.tenant.project}",
    )
    assert api_client.get(scope.url).status_code == 404
    api_client.headers.pop("Authorization")
    assert api_client.get(scope.url).status_code == 401


def test_bounded_read_queries_and_http_measurement(api_client: TestClient, scope: Scope) -> None:
    statements: list[str] = []

    def capture(
        _conn: object,
        _cursor: object,
        statement: str,
        _params: object,
        _context: object,
        _many: object,
    ) -> None:
        statements.append(statement)

    event.listen(Engine, "before_cursor_execute", capture)
    timings: list[float] = []
    response_bytes = 0
    try:
        for _ in range(6):
            statements.clear()
            start = time.perf_counter()
            response = api_client.get(scope.url)
            timings.append((time.perf_counter() - start) * 1000)
            response_bytes = len(response.content)
            assert response.status_code == 200, response.text
            assert sum("WITH abilities" in x for x in statements) == 1
            assert len(statements) == 4  # identity, active caller, context, single full read
        print(  # noqa: T201 - explicit local measurement output
            f"Library HTTP: 14 variables, warm p95={max(timings[1:]):.3f} ms, "
            f"bytes={response_bytes}"
        )
    finally:
        event.remove(Engine, "before_cursor_execute", capture)


def test_stress_http_measurement(api_client: TestClient, scope: Scope) -> None:
    """10x visible library plus the separately assumed version stress workload."""
    admin_sql(
        "INSERT INTO fieldmaps.library_variables(level,organization_id,project_id,code,group_name,section,settings) "  # noqa: E501 - SQL column list
        "SELECT 'project',:'org',:'project','Stress'||n,'Synthetic stress','Record',"
        "jsonb_build_object('label','Synthetic stress '||n,'kind','text',"
        "'exportColumn','stress_'||n,'source','Synthetic stress') FROM generate_series(1,5686)n;"
        "INSERT INTO fieldmaps.form_versions(id,organization_id,project_id,form_id,"
        "code,version,state,definition) SELECT gen_random_uuid(),:'org',:'project',:'form',"
        "'stress-'||n,n,'draft',jsonb_build_object('questions',(SELECT jsonb_agg("
        "jsonb_build_object('id','q'||q,'librarySource',jsonb_build_object('variableId',"
        ":'variable'))) FROM generate_series(1,100)q)) FROM generate_series(2,10001)n; "
        "ANALYZE fieldmaps.library_variables; ANALYZE fieldmaps.form_versions;",
        f"org={scope.tenant.org}",
        f"project={scope.tenant.project}",
        f"form={scope.tenant.form}",
        f"variable={scope.org_var}",
    )
    timings: list[float] = []
    size = 0
    for _ in range(6):
        start = time.perf_counter()
        response = api_client.get(scope.url)
        timings.append((time.perf_counter() - start) * 1000)
        assert response.status_code == 200, response.text
        document = DOC.validate_json(response.content)
        variables = document["variables"]
        assert isinstance(variables, list)
        assert len(variables) == 5700
        size = len(response.content)
    print(  # noqa: T201 - explicit reproducible stress measurement
        f"Stress HTTP: 5700 variables, 10000 versions x 100 tags, "
        f"warm p95={max(timings[1:]):.3f} ms, bytes={size}"
    )


def test_owner_scope_and_deleted_caller(
    api_client: TestClient, signer: Signer, scope: Scope
) -> None:
    sign_in(api_client, signer, scope.tenant.users["owner"])
    org_url = f"/v1/orgs/{scope.tenant.org}/library/variables"
    assert api_client.get(f"{org_url}/{scope.project_var}").status_code == 404
    sibling = uuid4()
    foreign = uuid4()
    admin_sql(
        "INSERT INTO fieldmaps.projects(id,organization_id,name,code) "
        "VALUES (:'sibling',:'org','Sibling','sibling'); "
        "INSERT INTO fieldmaps.library_variables(id,level,organization_id,project_id,"
        "code,group_name,section,settings) VALUES (:'foreign','project',:'org',:'sibling',"
        '\'Sibling1\',\'Synthetic\',\'Record\',\'{"label":"Sibling","kind":"text",'
        '"exportColumn":"sibling","source":"fixture"}\');',
        f"sibling={sibling}",
        f"foreign={foreign}",
        f"org={scope.tenant.org}",
    )
    try:
        assert len(read_library(api_client, scope.url).variables) == 14
        assert api_client.get(f"{scope.url}/{foreign}/usage").status_code == 404
    finally:
        admin_sql(
            "DELETE FROM fieldmaps.library_variables WHERE id=:'id'; "
            "DELETE FROM fieldmaps.projects WHERE id=:'project';",
            f"id={foreign}",
            f"project={sibling}",
        )
    sign_in(api_client, signer, scope.tenant.users["manager"])
    admin_sql(
        "UPDATE fieldmaps.profiles SET deleted_at=now() WHERE user_id=:'id';",
        f"id={scope.tenant.users['manager']}",
    )
    response = api_client.get(scope.url)
    assert response.status_code == 403
    assert "account_deleted" in response.text


def test_guarded_delete(api_client: TestClient, scope: Scope, signer: Signer) -> None:
    path = f"{scope.url}/{scope.project_var}"
    tag = api_client.get(path).headers["etag"]
    headers = {"If-Match": tag}
    for invalid in ["*", f"W/{tag}", f"{tag},{tag}", "bad"]:
        assert api_client.delete(path, headers={"If-Match": invalid}).status_code == 428
    assert api_client.delete(path).status_code == 428
    for stale in [
        tag.replace(':1"', ':2"'),
        tag.replace(str(scope.project_var), str(scope.site_var)),
    ]:
        assert api_client.delete(path, headers={"If-Match": stale}).status_code == 412
    assert api_client.request("DELETE", path, headers=headers, json={}).status_code == 422
    assert api_client.delete(f"{scope.url}/{scope.org_var}", headers=headers).status_code == 403
    universal = next(
        e.variable
        for e in read_library(api_client, scope.url).variables
        if e.variable.level == "universal"
    )
    assert api_client.delete(f"{scope.url}/{universal.id}", headers=headers).status_code == 403
    sign_in(api_client, signer, scope.tenant.users["viewer"])
    assert api_client.delete(path, headers=headers).status_code == 403
    sign_in(api_client, signer, scope.tenant.users["manager"])
    deleted = api_client.delete(path, headers=headers)
    assert deleted.status_code == 204, deleted.text
    assert deleted.content == b""
    assert api_client.get(path).status_code == 404
    assert api_client.delete(path, headers=headers).status_code == 404


def test_delete_dependency_blockers(api_client: TestClient, scope: Scope, signer: Signer) -> None:
    sign_in(api_client, signer, scope.tenant.users["owner"])
    org = f"/v1/orgs/{scope.tenant.org}/library/variables"
    path = f"{org}/{scope.org_var}"
    headers = {"If-Match": api_client.get(path).headers["etag"]}
    assert api_client.delete(f"{org}/{scope.site_var}", headers=headers).status_code == 404
    for route in [path, f"{scope.url}/{scope.org_var}"]:
        result = api_client.delete(route, headers=headers)
        assert result.status_code == 409, result.text
        error = ErrorEnvelope.model_validate_json(result.content).error
        assert error.code == "library_in_use"
        blockers = LibraryBlockers.model_validate(error.details)
        assert blockers.templates == []
        assert [v.id for v in blockers.variables] == [scope.dependent]
    child = f"{scope.url}/{scope.dependent}"
    assert (
        api_client.delete(
            child, headers={"If-Match": api_client.get(child).headers["etag"]}
        ).status_code
        == 204
    )
    assert api_client.delete(path, headers=headers).status_code == 204


def test_delete_rechecks_access_after_wait(api_client: TestClient, scope: Scope) -> None:
    tenant = scope.tenant
    path = f"{scope.url}/{scope.project_var}"
    stale = f'"library-variable:{scope.project_var}:2"'

    def delete() -> None:
        response = api_client.delete(path, headers={"If-Match": stale})
        assert response.status_code == 403, response.text

    async def race() -> None:
        engine = create_async_engine(connection_url())
        try:
            async with engine.begin() as owner:
                await owner.execute(
                    text("SELECT set_config('fieldmaps.user_id', :id, true)"),
                    {"id": str(tenant.users["owner"])},
                )
                # Keep a second explicit manager as required by the membership invariant.
                await owner.execute(
                    text("SELECT fieldmaps_private.set_project_role(:project,:viewer,'manager')"),
                    {"project": tenant.project, "viewer": tenant.users["viewer"]},
                )
                await owner.execute(
                    text("SELECT fieldmaps_private.set_project_role(:project,:manager,'viewer')"),
                    {"project": tenant.project, "manager": tenant.users["manager"]},
                )
                # The API still sees a manager until this transaction commits.
                async with anyio.create_task_group() as tasks:
                    tasks.start_soon(anyio.to_thread.run_sync, delete)
                    try:
                        with anyio.fail_after(5):
                            while not await owner.scalar(
                                text("""
                                SELECT EXISTS(SELECT FROM pg_locks l
                                  WHERE l.locktype='advisory' AND NOT l.granted
                                  AND pg_backend_pid()=ANY(pg_blocking_pids(l.pid)))
                            """)
                            ):
                                await anyio.lowlevel.checkpoint()
                    finally:
                        await owner.commit()
        finally:
            await engine.dispose()

    anyio.run(race)
    assert api_client.get(path).status_code == 200


def test_delete_grants_and_dynamic_reference(api_client: TestClient, scope: Scope) -> None:
    assert (
        admin_sql("""
        SELECT NOT has_function_privilege('fieldmaps_api',
          'fieldmaps_private.lock_library_write(uuid)', 'EXECUTE')
        AND NOT has_table_privilege('fieldmaps_api','fieldmaps.library_variables','DELETE')
        AND NOT EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r
          WHERE has_function_privilege(r,
            'fieldmaps_private.delete_library_variable(uuid,uuid,uuid,uuid,bigint)','EXECUTE'));
    """)
        == "t"
    )
    admin_sql(
        """
        UPDATE fieldmaps.library_variables SET settings=(settings-'maxLength') ||
          '{"kind":"one","options":[{"code":"x","label":"X"}]}'::jsonb
        WHERE id=:'parent';
        UPDATE fieldmaps.library_variables SET settings=(settings-'maxLength') ||
          jsonb_build_object('kind','one','exportColumn','child','dynamicFrom',
            jsonb_build_object('question',:'parent','sets',
              '{"x":{"code":"X","label":"Child","exportColumn":"child",
              "options":[{"code":"a","label":"A"}]}}'::jsonb))
        WHERE id=:'child';
    """,
        f"parent={scope.project_var}",
        f"child={scope.dependent}",
    )
    path = f"{scope.url}/{scope.project_var}"
    header = {"If-Match": api_client.get(path).headers["etag"]}
    result = api_client.delete(path, headers=header)
    assert result.status_code == 409
    assert str(scope.dependent) in result.text


def create_item(key: str, **settings: JsonValue) -> dict[str, JsonValue]:
    return {
        "client_key": key,
        "code": key,
        "group": "Local",
        "section": "Play",
        "level": "project",
        "settings": {
            "kind": "text",
            "label": key,
            "exportColumn": key,
            "source": "Local",
            **settings,
        },
    }


def replacement(**settings: JsonValue) -> dict[str, JsonValue]:
    item = create_item("parent", **settings)
    return {k: item[k] for k in ("group", "section", "settings")}


def test_atomic_save_to_library(api_client: TestClient, scope: Scope) -> None:
    parent = create_item("parent", kind="one", options=[{"code": "yes", "label": "Yes"}])
    child = create_item(
        "child",
        dependsOn={
            "kind": "any",
            "of": [{"kind": "equals", "question": "new:parent", "option": "yes"}],
        },
    )
    response = api_client.post(scope.url, json={"items": [child, parent]})
    assert response.status_code == 201, response.text
    assert "new:parent" not in response.text
    # Only the response carries the computed ETag.
    doc = DOC.validate_json(response.content)
    rows = doc["variables"]
    assert isinstance(rows, list)
    for row in rows:
        assert isinstance(row, dict)
        v = row["variable"]
        assert isinstance(v, dict)
        assert v.pop("etag") == f'"library-variable:{v["id"]}:1"'
    created = VariablesCreated.model_validate(doc).variables
    assert [v.client_key for v in created] == ["child", "parent"]
    c, p = [entry.variable for entry in created]
    assert str(p.id) in c.settings.model_dump_json()
    path = f"{scope.url}/{p.id}"
    headers = {"If-Match": p.etag}
    edited = replacement(kind="one", options=[{"code": "no", "label": "No"}])
    blocked = api_client.put(path, json=edited, headers=headers)
    assert blocked.status_code == 409, blocked.text
    assert "library_dependency_conflict" in blocked.text
    assert str(c.id) in blocked.text
    assert api_client.get(path).headers["etag"] == p.etag
    assert api_client.put(path, json=edited).status_code == 428
    valid = replacement(kind="one", options=[{"code": "yes", "label": "Yes"}])
    updated = api_client.put(path, json=valid, headers=headers)
    assert updated.status_code == 200, updated.text
    assert updated.headers["etag"] == f'"library-variable:{p.id}:2"'
    assert api_client.put(path, json=valid, headers=headers).status_code == 412
    assert api_client.delete(path, headers={"If-Match": updated.headers["etag"]}).status_code == 409
    conflict = api_client.post(scope.url, json={"items": [create_item("rollback"), parent]})
    assert conflict.status_code == 409, conflict.text
    assert "library_code_conflict" in conflict.text
    assert str(p.id) in conflict.text
    assert all(e.variable.code != "rollback" for e in read_library(api_client, scope.url).variables)


def test_invalid_proposals_rollback(api_client: TestClient, scope: Scope) -> None:
    def rule(key: str) -> dict[str, JsonValue]:
        return {"kind": "answered", "question": "new:" + key}

    for items, reason in [
        ([create_item("child", dependsOn=rule("missing"))], "reference_unavailable"),
        (
            [create_item("a", dependsOn=rule("b")), create_item("b", dependsOn=rule("a"))],
            "reference_cycle",
        ),
        (
            [
                create_item("a"),
                create_item(
                    "b", dependsOn={"kind": "includes", "question": "new:a", "option": "x"}
                ),
            ],
            "reference_type",
        ),
        ([create_item("a", kind="number", min=4, max=1)], "invalid_settings"),
        (
            [
                create_item(
                    "a",
                    kind="one",
                    options=[{"code": "x", "label": "X"}, {"code": "x", "label": "Y"}],
                )
            ],
            "invalid_settings",
        ),
        (
            [create_item("a", dependsOn={"kind": "answered", "question": str(scope.site_var)})],
            "reference_scope",
        ),
        ([create_item("a"), create_item("a")], "invalid_settings"),
    ]:
        response = api_client.post(scope.url, json={"items": items})
        assert response.status_code == 422, response.text
        assert "library_invalid" in response.text
        assert reason in response.text
    assert len(read_library(api_client, scope.url).variables) == 14


def test_write_roles_and_limits(api_client: TestClient, scope: Scope, signer: Signer) -> None:
    item = create_item("local")
    org_item = {**item, "level": "organization"}
    site_item = {**item, "level": "site", "site_id": str(scope.tenant.site)}
    assert api_client.post(scope.url, json={"items": [org_item]}).status_code == 403
    assert api_client.post(scope.url, json={"items": [site_item]}).status_code == 201
    assert api_client.post(scope.url, json={"items": [item, site_item]}).status_code == 422
    assert (
        api_client.post(
            scope.url, json={"items": [{**site_item, "site_id": str(uuid4())}]}
        ).status_code
        == 404
    )
    assert (
        api_client.post(scope.url, json={"items": [{**item, "id": str(uuid4())}]}).status_code
        == 422
    )
    path = f"{scope.url}/{scope.project_var}"
    tag = api_client.get(path).headers["etag"]
    assert (
        api_client.put(
            path, headers=[("If-Match", tag), ("If-Match", tag)], json=replacement()
        ).status_code
        == 428
    )
    assert (
        api_client.put(
            path, headers={"If-Match": tag}, json={**replacement(), "code": "new"}
        ).status_code
        == 422
    )
    for size in [33000, 132000]:
        large = api_client.post(
            scope.url, json={"items": [create_item("large", placeholder="x" * size)]}
        )
        assert large.status_code == 413
        assert "payload_too_large" in large.text
    sign_in(api_client, signer, scope.tenant.users["viewer"])
    assert api_client.post(scope.url, json={"items": [item]}).status_code == 403
    assert api_client.put(path, json=replacement(), headers={"If-Match": tag}).status_code == 403
    sign_in(api_client, signer, scope.tenant.users["admin"])
    org_url = f"/v1/orgs/{scope.tenant.org}/library/variables"
    assert api_client.post(org_url, json={"items": [item]}).status_code == 403
    assert api_client.post(org_url, json={"items": [org_item]}).status_code == 201
    org_path = f"{org_url}/{scope.org_var}"
    headers = {"If-Match": api_client.get(org_path).headers["etag"]}
    assert api_client.put(org_path, json=replacement(), headers=headers).status_code == 200


def test_dynamic_and_temporal_references(api_client: TestClient, scope: Scope) -> None:
    parent = create_item("parent", kind="one", options=[{"code": "x", "label": "X"}])
    group: dict[str, JsonValue] = {
        "code": "Choice",
        "label": "Choice",
        "exportColumn": "child",
        "options": [{"code": "y", "label": "Y"}],
    }

    def child(key: str) -> dict[str, JsonValue]:
        return create_item(
            "child", kind="one", dynamicFrom={"question": "new:parent", "sets": {key: group}}
        )

    bad = api_client.post(scope.url, json={"items": [parent, child("absent")]})
    assert bad.status_code == 422
    assert "option_missing" in bad.text
    assert api_client.post(scope.url, json={"items": [parent, child("x")]}).status_code == 201
    data = read_library(api_client, scope.url)
    identity = next(e.variable.id for e in data.variables if e.variable.code == "child")
    grandchild = create_item(
        "grandchild", dependsOn={"kind": "equals", "question": str(identity), "option": "y"}
    )
    assert api_client.post(scope.url, json={"items": [grandchild]}).status_code == 201
    date = create_item("date", kind="dateTime", dateTime={"mode": "date", "timeZone": "UTC"})
    for day, status in [("2025-02-29", 422), ("2024-02-29", 201)]:
        condition = create_item(
            "event", dependsOn={"kind": "equals", "question": "new:date", "option": day}
        )
        result = api_client.post(scope.url, json={"items": [date, condition]})
        assert result.status_code == status, result.text


def competing_write(
    scope: Scope, first: TextClause, parameters: dict[str, object], second: Callable[[], None]
) -> None:
    async def race() -> None:
        engine = create_async_engine(connection_url())
        try:
            async with engine.begin() as tx:
                await tx.execute(
                    text("SELECT set_config('fieldmaps.user_id', :id, true)"),
                    {"id": str(scope.tenant.users["manager"])},
                )
                await tx.execute(first, parameters)
                async with anyio.create_task_group() as tasks:
                    tasks.start_soon(anyio.to_thread.run_sync, second)
                    try:
                        with anyio.fail_after(5):
                            while not await tx.scalar(
                                text("""
                                SELECT EXISTS(SELECT FROM pg_locks l
                                WHERE l.locktype='advisory' AND NOT l.granted
                                AND pg_backend_pid()=ANY(pg_blocking_pids(l.pid)))
                            """)
                            ):
                                await anyio.lowlevel.checkpoint()
                    finally:
                        await tx.commit()
        finally:
            await engine.dispose()

    anyio.run(race)


def test_write_races(api_client: TestClient, scope: Scope) -> None:
    """Hold a real restricted-role write uncommitted until the competing API call is blocked."""
    org, project = scope.tenant.org, scope.tenant.project
    parent = scope.project_var
    site = scope.site_var

    def params(identity: UUID, revision: int = 1) -> dict[str, object]:
        return {
            "org": org,
            "project": project,
            "id": identity,
            "expected_id": identity,
            "revision": revision,
        }

    def respond(identity: UUID, body: dict[str, JsonValue], status: int, code: str) -> None:
        result = api_client.put(
            f"{scope.url}/{identity}",
            json=body,
            headers={"If-Match": f'"library-variable:{identity}:1"'},
        )
        assert result.status_code == status, result.text
        assert code in result.text

    def after_delete() -> None:
        child = create_item(
            "orphan", dependsOn={"kind": "answered", "question": str(scope.dependent)}
        )
        child.update(level="site", site_id=str(scope.tenant.site))
        refusal = api_client.post(scope.url, json={"items": [child]})
        assert refusal.status_code == 422, refusal.text
        assert "reference_unavailable" in refusal.text

    competing_write(scope, library_sql.DELETE_VARIABLE, params(scope.dependent), after_delete)
    assert all(e.variable.code != "orphan" for e in read_library(api_client, scope.url).variables)
    # The old parent is text. A new bound invalidates the comparison submitted by the waiter.
    edit = replacement(maxLength=2)
    condition = replacement(dependsOn={"kind": "equals", "question": str(parent), "option": "long"})
    competing_write(
        scope,
        library_sql.REPLACE_VARIABLE,
        {**params(parent), "body": json.dumps(edit)},
        lambda: respond(site, condition, 422, "reference_type"),
    )
    competing_write(
        scope,
        library_sql.REPLACE_VARIABLE,
        {**params(site), "body": json.dumps(replacement())},
        lambda: respond(site, replacement(), 412, "revision_conflict"),
    )
    # Two same-level edits would introduce a cycle if either saw the other's old settings.
    assert api_client.post(scope.url, json={"items": [create_item("second")]}).status_code == 201
    other = next(
        e.variable.id
        for e in read_library(api_client, scope.url).variables
        if e.variable.code == "second"
    )
    link = replacement(dependsOn={"kind": "answered", "question": str(other)})
    reverse = replacement(dependsOn={"kind": "answered", "question": str(parent)})
    competing_write(
        scope,
        library_sql.REPLACE_VARIABLE,
        {**params(parent, 2), "body": json.dumps(link)},
        lambda: respond(other, reverse, 422, "reference_cycle"),
    )

    # A child committed first must be visible to a waiting DELETE, including its safe label.
    def blocked_delete() -> None:
        result = api_client.delete(
            f"{scope.url}/{parent}", headers={"If-Match": f'"library-variable:{parent}:3"'}
        )
        assert result.status_code == 409, result.text
        assert "library_in_use" in result.text
        assert "newchild" in result.text

    child = create_item("newchild", dependsOn={"kind": "answered", "question": str(parent)})
    competing_write(
        scope,
        library_sql.CREATE_VARIABLES,
        {"org": org, "project": project, "items": json.dumps([child])},
        blocked_delete,
    )

    # A concurrent parent replacement removes the exact option needed by a new rule.
    choice = create_item(
        "choice", kind="one", options=[{"code": "x", "label": "X"}, {"code": "y", "label": "Y"}]
    )
    assert api_client.post(scope.url, json={"items": [choice]}).status_code == 201
    choice_id = next(
        e.variable.id
        for e in read_library(api_client, scope.url).variables
        if e.variable.code == "choice"
    )
    remove_x = replacement(kind="one", options=[{"code": "y", "label": "Y"}])
    needs_x = replacement(dependsOn={"kind": "equals", "question": str(choice_id), "option": "x"})
    competing_write(
        scope,
        library_sql.REPLACE_VARIABLE,
        {**params(choice_id), "body": json.dumps(remove_x)},
        lambda: respond(other, needs_x, 422, "option_missing"),
    )


def test_rule_bounds_and_private_grants(api_client: TestClient, scope: Scope) -> None:
    leaf: dict[str, JsonValue] = {"kind": "answered", "question": str(scope.org_var)}
    nested: JsonValue = leaf
    for _ in range(8):
        nested = {"kind": "any", "of": [nested]}
    too_many: list[JsonValue] = [leaf for _ in range(65)]
    conditions: list[JsonValue] = [nested, {"kind": "all", "of": too_many}, {**leaf, "extra": True}]
    for condition in conditions:
        result = api_client.post(
            scope.url, json={"items": [create_item("deep", dependsOn=condition)]}
        )
        assert result.status_code == 422, result.text
        assert "library_invalid" in result.text
    assert (
        admin_sql("""
        SELECT NOT EXISTS (
          SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='fieldmaps_private' AND p.proname LIKE '%library%'
            AND (has_function_privilege('anon',p.oid,'execute')
              OR has_function_privilege('authenticated',p.oid,'execute')
              OR has_function_privilege('service_role',p.oid,'execute')
              OR (p.proname NOT IN ('create_library_variables','replace_library_variable',
                    'delete_library_variable','create_library_template','replace_library_template',
                      'delete_library_template','lock_library_template_start') AND
                        has_function_privilege('fieldmaps_api',p.oid,'execute')))
        );
    """)
        == "t"
    )


def test_form_copy_is_tagged_only_by_explicit_save(api_client: TestClient, scope: Scope) -> None:
    base = f"/v1/projects/{scope.tenant.project}"
    q: dict[str, JsonValue] = {
        "id": "notes",
        "code": "Notes",
        "act": "Record",
        "label": "Notes",
        "kind": "text",
        "source": "Local",
        "exportColumn": "notes",
    }
    definition: dict[str, JsonValue] = {
        "version": "test-v1",
        "title": "Library copy",
        "status": "draft",
        "summary": "Test",
        "inclusion": "Test",
        "source": "Local",
        "questions": [q],
    }
    made = api_client.post(
        f"{base}/forms", json={"code": "tag-copy", "name": "Library copy", "definition": definition}
    )
    assert made.status_code == 201, made.text
    draft = FormVersionDetail.model_validate_json(made.content)
    url = f"{base}/form-versions/{draft.code}"
    item = create_item("notes", label="Notes")
    item.update(section="Record", code="Notes")
    added = api_client.post(scope.url, json={"items": [item]})
    assert added.status_code == 201, added.text
    rows = DOC.validate_json(added.content)["variables"]
    assert isinstance(rows, list)
    first = rows[0]
    assert isinstance(first, dict)
    v = first["variable"]
    assert isinstance(v, dict)
    variable_url = f"{scope.url}/{v['id']}"
    assert FormVersionDetail.model_validate_json(api_client.get(url).content) == draft
    assert (
        VariableUsage.model_validate_json(
            api_client.get(variable_url + "/usage").content
        ).used_in_forms
        == 0
    )
    q["librarySource"] = {
        "variableId": v["id"],
        "code": v["code"],
        "level": v["level"],
        "copiedRevision": v["revision"],
        "copiedAt": "2026-12-17T00:00:00Z",
        "edited": False,
    }
    saved = api_client.put(url, headers={"If-Match": draft.etag}, json={"definition": definition})
    assert saved.status_code == 200, saved.text
    assert (
        VariableUsage.model_validate_json(
            api_client.get(variable_url + "/usage").content
        ).used_in_forms
        == 1
    )
    etag = v["etag"]
    assert isinstance(etag, str)
    changed = api_client.put(
        variable_url, json=replacement(label="New wording"), headers={"If-Match": etag}
    )
    assert changed.status_code == 200, changed.text
    assert (
        api_client.delete(variable_url, headers={"If-Match": changed.headers["etag"]}).status_code
        == 204
    )
    assert FormVersionDetail.model_validate_json(api_client.get(url).content).definition[
        "questions"
    ] == [q]


def test_required_columns_on_create(api_client: TestClient, scope: Scope) -> None:
    parent = create_item("parent")
    child = create_item(
        "child", exportColumn="parent", dependsOn={"kind": "answered", "question": "new:parent"}
    )
    response = api_client.post(scope.url, json={"items": [child, parent]})
    assert response.status_code == 422, response.text
    assert "duplicate_column" in response.text
    # Both rows rolled back. Alternatives that are never required together remain valid.
    alternative = create_item("child", exportColumn="parent")
    assert api_client.post(scope.url, json={"items": [parent, alternative]}).status_code == 201


def test_required_columns_on_edit(api_client: TestClient, scope: Scope) -> None:
    parent = create_item("parent")
    child = create_item("child", dependsOn={"kind": "answered", "question": "new:parent"})
    assert api_client.post(scope.url, json={"items": [child, parent]}).status_code == 201
    variables = {e.variable.code: e.variable for e in read_library(api_client, scope.url).variables}
    root, middle = variables["parent"], variables["child"]
    same_parent: dict[str, JsonValue] = {"kind": "answered", "question": str(middle.id)}
    leaf = create_item("leaf", dependsOn=same_parent)
    peer = create_item("peer", exportColumn="leaf", dependsOn=same_parent)
    assert api_client.post(scope.url, json={"items": [leaf, peer]}).status_code == 201

    path = f"{scope.url}/{root.id}"
    for column, expected in [("child", ["child", "leaf", "peer"]), ("leaf", ["leaf", "peer"])]:
        refused = api_client.put(
            path, json=replacement(exportColumn=column), headers={"If-Match": root.etag}
        )
        assert refused.status_code == 409, refused.text
        error = ErrorEnvelope.model_validate_json(refused.content).error
        assert error.code == "library_dependency_conflict"
        blockers = LibraryBlockers.model_validate(error.details)
        assert [v.code for v in blockers.variables] == expected
        assert {issue.kind for issue in blockers.issues} == {"duplicate_column"}
        assert {issue.data_column for issue in blockers.issues} == {column}
        assert api_client.get(path).headers["etag"] == root.etag

    # A shared ancestor reached twice in a diamond still contributes one question.
    diamond = create_item(
        "diamond",
        dependsOn={
            "kind": "all",
            "of": [same_parent, {"kind": "answered", "question": str(root.id)}],
        },
    )
    assert api_client.post(scope.url, json={"items": [diamond]}).status_code == 201


def test_required_columns_across_display_and_dynamic_parents(
    api_client: TestClient, scope: Scope
) -> None:
    """A child requiring two alternatives with the same column cannot be copied."""
    display_parent = create_item("display", exportColumn="shared")
    dynamic_parent = create_item(
        "dynamic", exportColumn="shared", kind="one", options=[{"code": "x", "label": "X"}]
    )
    assert (
        api_client.post(scope.url, json={"items": [display_parent, dynamic_parent]}).status_code
        == 201
    )
    rows = {e.variable.code: e.variable for e in read_library(api_client, scope.url).variables}
    child = create_item(
        "child",
        kind="one",
        dependsOn={"kind": "answered", "question": str(rows["display"].id)},
        dynamicFrom={
            "question": str(rows["dynamic"].id),
            "sets": {
                "x": {
                    "code": "Choice",
                    "label": "Choice",
                    "exportColumn": "child",
                    "options": [{"code": "y", "label": "Y"}],
                }
            },
        },
    )
    response = api_client.post(scope.url, json={"items": [child]})
    assert response.status_code == 422, response.text
    error = ErrorEnvelope.model_validate_json(response.content).error
    assert error.code == "library_invalid"
    issues = LibraryBlockers.model_validate(error.details).issues
    assert [(issue.kind, issue.data_column) for issue in issues] == [("duplicate_column", "shared")]

    # Separate alternatives remain usable; editing one to depend on the other is refused.
    row = rows["display"]
    response = api_client.put(
        f"{scope.url}/{row.id}",
        headers={"If-Match": row.etag},
        json=replacement(
            exportColumn="shared",
            dependsOn={"kind": "answered", "question": str(rows["dynamic"].id)},
        ),
    )
    assert response.status_code == 422, response.text
    assert "duplicate_column" in response.text
    assert api_client.get(f"{scope.url}/{row.id}").headers["etag"] == row.etag
