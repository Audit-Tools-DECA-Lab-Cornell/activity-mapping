"""Reference template CRUD, scoping, blockers and atomic schema-3 draft creation."""

import json
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from uuid import UUID, uuid4

import anyio
import pytest
from fastapi.testclient import TestClient
from pydantic import JsonValue, TypeAdapter
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.sql.elements import TextClause

from fieldmaps_api.errors import ErrorEnvelope
from fieldmaps_api.form_schemas import FormVersionDetail
from fieldmaps_api.library_schemas import LibraryBlockers, VariableUsage
from tests.local_database import admin_sql, connection_url
from tests.signing import Signer
from tests.tenant_fixtures import Tenant, cleanup_tenant, create_tenant, sign_in
from tests.test_library_api import create_item, replacement

pytestmark = pytest.mark.integration
DOC = TypeAdapter(dict[str, JsonValue])
ROWS = TypeAdapter(list[dict[str, JsonValue]])


@dataclass(frozen=True)
class Recipe:
    tenant: Tenant
    parent: UUID
    child: UUID
    alternate: UUID
    project_variable: UUID

    @property
    def org(self) -> str:
        return f"/v1/orgs/{self.tenant.org}/library"

    @property
    def project(self) -> str:
        return f"/v1/projects/{self.tenant.project}/library"

    def body(self, *ids: UUID) -> dict[str, JsonValue]:
        return {
            "name": "Synthetic recipe",
            "description": "Fictional test questions",
            "round": "standard",
            "variable_ids": [str(i) for i in ids],
        }


def save_variables(client: TestClient, route: str, *items: dict[str, JsonValue]) -> list[UUID]:
    response = client.post(route, json={"items": items})
    assert response.status_code == 201, response.text
    data = DOC.validate_json(response.content)["variables"]
    assert isinstance(data, list)
    ids: list[UUID] = []
    for entry in data:
        assert isinstance(entry, dict)
        variable = entry["variable"]
        assert isinstance(variable, dict)
        ids.append(UUID(str(variable["id"])))
    return ids


@pytest.fixture
def recipe(api_client: TestClient, signer: Signer) -> Iterator[Recipe]:
    tenant = Tenant.new()
    create_tenant(tenant)
    try:
        sign_in(api_client, signer, tenant.users["owner"])
        org = f"/v1/orgs/{tenant.org}/library/variables"
        parent = create_item(
            "parent",
            kind="one",
            options=[
                {"code": "yes", "label": "Yes"},
                {"code": "no", "label": "No"},
            ],
        )
        child = create_item(
            "child",
            kind="one",
            dependsOn={
                "kind": "all",
                "of": [{"kind": "equals", "question": "new:parent", "option": "yes"}],
            },
            dynamicFrom={
                "question": "new:parent",
                "sets": {
                    "yes": {
                        "code": "Choice",
                        "label": "Choice",
                        "exportColumn": "child",
                        "options": [{"code": "x", "label": "X"}],
                    }
                },
            },
        )
        alternate = create_item("alternative", exportColumn="parent")
        for item in (parent, child, alternate):
            item["level"] = "organization"
        p, c = save_variables(api_client, org, parent, child)
        (a,) = save_variables(api_client, org, alternate)
        (project_var,) = save_variables(
            api_client, f"/v1/projects/{tenant.project}/library/variables", create_item("project")
        )
        yield Recipe(tenant, p, c, a, project_var)
    finally:
        admin_sql(
            "DELETE FROM fieldmaps.form_templates WHERE organization_id=:'org'; "
            "DELETE FROM fieldmaps.library_variables WHERE organization_id=:'org';",
            f"org={tenant.org}",
        )
        cleanup_tenant(tenant)


def create_template(client: TestClient, recipe: Recipe, *ids: UUID) -> tuple[str, str]:
    response = client.post(recipe.org + "/templates", json=recipe.body(*ids))
    assert response.status_code == 201, response.text
    body = DOC.validate_json(response.content)
    assert body["variable_ids"] == [str(i) for i in ids]
    assert body["variable_count"] == len(ids)
    assert body["etag"] == response.headers["etag"]
    return str(body["id"]), response.headers["etag"]


def test_template_routes_roles_and_etags(
    api_client: TestClient, signer: Signer, recipe: Recipe
) -> None:
    identity, tag = create_template(api_client, recipe, recipe.parent, recipe.child)
    org_route = recipe.org + "/templates"
    project_route = recipe.project + "/templates"
    assert api_client.get("/v1/form-templates").status_code == 404
    for role, project_status, org_status in [
        ("owner", 200, 200),
        ("admin", 200, 200),
        ("manager", 200, 403),
        ("viewer", 200, 403),
        ("observer", 403, 403),
        ("member", 404, 403),
    ]:
        sign_in(api_client, signer, recipe.tenant.users[role])
        for route, status in [(org_route, org_status), (project_route, project_status)]:
            response = api_client.get(route)
            assert response.status_code == status, response.text
            if status == 200:
                row = next(r for r in ROWS.validate_json(response.content) if r["id"] == identity)
                assert row["variable_count"] == 2
                assert "variable_ids" not in row
                assert "definition" not in row
                assert row["etag"] == tag
                detail = api_client.get(f"{route}/{identity}")
                assert detail.status_code == 200, detail.text
                assert detail.headers["etag"] == tag
                assert detail.headers["cache-control"] == "private, no-store"
    sign_in(api_client, signer, recipe.tenant.users["manager"])
    assert api_client.post(org_route, json=recipe.body(recipe.parent)).status_code == 403
    assert api_client.post(project_route, json=recipe.body(recipe.parent)).status_code == 405
    sign_in(api_client, signer, recipe.tenant.users["owner"])
    path = f"{org_route}/{identity}"
    for bad in ("*", f"W/{tag}", f"{tag},{tag}", tag.replace("template", "variable")):
        assert (
            api_client.put(
                path, json=recipe.body(recipe.parent), headers={"If-Match": bad}
            ).status_code
            == 428
        )
    assert api_client.delete(path).status_code == 428
    body = recipe.body(recipe.parent)
    saved = api_client.put(path, json=body, headers={"If-Match": tag})
    assert saved.status_code == 200, saved.text
    new_tag = saved.headers["etag"]
    assert new_tag != tag
    assert api_client.put(path, json=body, headers={"If-Match": tag}).status_code == 412
    assert api_client.delete(path, headers={"If-Match": tag}).status_code == 412
    assert api_client.delete(path, headers={"If-Match": new_tag}).status_code == 204
    assert api_client.get(path).status_code == 404
    api_client.headers.pop("Authorization")
    assert api_client.get(project_route).status_code == 401


def test_scope_and_recipe_failures_are_atomic(api_client: TestClient, recipe: Recipe) -> None:
    identity, tag = create_template(api_client, recipe, recipe.parent, recipe.child)
    route = f"{recipe.org}/templates/{identity}"
    before = api_client.get(route).content
    for ids, kind in [
        ([recipe.child], "parent_missing"),
        ([recipe.child, recipe.parent], "parent_order"),
        ([recipe.parent, recipe.parent], "duplicate_variable"),
        ([recipe.parent, recipe.alternate], "duplicate_column"),
        ([recipe.project_variable], "reference_scope"),
        ([uuid4()], "reference_unavailable"),
    ]:
        response = api_client.put(route, json=recipe.body(*ids), headers={"If-Match": tag})
        assert response.status_code == 422, response.text
        error = ErrorEnvelope.model_validate_json(response.content).error
        assert error.code == "library_invalid"
        assert kind in {i.kind for i in LibraryBlockers.model_validate(error.details).issues}
        assert api_client.get(route).content == before
    assert api_client.get(recipe.org + "/templates?search=x").status_code == 422


def test_foreign_template_and_variable_are_invisible(
    api_client: TestClient, signer: Signer, recipe: Recipe
) -> None:
    identity, tag = create_template(api_client, recipe, recipe.parent)
    other = Tenant.new()
    create_tenant(other)
    try:
        sign_in(api_client, signer, other.users["owner"])
        route = f"/v1/orgs/{other.org}/library/templates"
        assert api_client.get(f"{route}/{identity}").status_code == 404
        assert (
            api_client.delete(f"{route}/{identity}", headers={"If-Match": tag}).status_code == 404
        )
        response = api_client.post(route, json=recipe.body(recipe.parent))
        assert response.status_code == 422, response.text
        assert "reference_unavailable" in response.text
        assert "Synthetic recipe" not in response.text
        start = api_client.post(
            f"/v1/projects/{other.project}/forms",
            json={
                "code": "foreign",
                "name": "Foreign",
                "template_id": identity,
            },
        )
        assert start.status_code == 404
    finally:
        cleanup_tenant(other)


def test_universal_is_read_only(api_client: TestClient, recipe: Recipe) -> None:
    identity = uuid4()
    admin_sql(
        "INSERT INTO fieldmaps.form_templates(id,level,name,description,round) "
        "VALUES(:'id','universal','Synthetic Universal','','inventory'); "
        "INSERT INTO fieldmaps.form_template_variables(template_id,position,variable_id) "
        "SELECT :'id',0,id FROM fieldmaps.library_variables "
        "WHERE level='universal' AND code='Age1';",
        f"id={identity}",
    )
    try:
        path = f"{recipe.org}/templates/{identity}"
        read = api_client.get(path)
        assert read.status_code == 200, read.text
        assert api_client.put(path, json=recipe.body(recipe.parent)).status_code == 403
        assert api_client.delete(path).status_code == 403
    finally:
        admin_sql("DELETE FROM fieldmaps.form_templates WHERE id=:'id';", f"id={identity}")


def test_variable_template_blockers_and_usage(api_client: TestClient, recipe: Recipe) -> None:
    identity, tag = create_template(api_client, recipe, recipe.parent, recipe.child)
    alt_id, alt_tag = create_template(api_client, recipe, recipe.alternate)
    parent_url = f"{recipe.org}/variables/{recipe.parent}"
    parent_tag = api_client.get(parent_url).headers["etag"]
    usage = api_client.get(f"{parent_url}/usage")
    assert usage.status_code == 200, usage.text
    assert [str(t.id) for t in VariableUsage.model_validate_json(usage.content).templates] == [
        identity
    ]
    removed_option = replacement(kind="one", options=[{"code": "no", "label": "No"}])
    edit = api_client.put(parent_url, json=removed_option, headers={"If-Match": parent_tag})
    assert edit.status_code == 409, edit.text
    blockers = LibraryBlockers.model_validate(
        ErrorEnvelope.model_validate_json(edit.content).error.details
    )
    assert [str(t.id) for t in blockers.templates] == [identity]
    assert [v.id for v in blockers.variables] == [recipe.child]
    delete = api_client.delete(parent_url, headers={"If-Match": parent_tag})
    assert delete.status_code == 409, delete.text
    assert [
        str(t.id)
        for t in LibraryBlockers.model_validate(
            ErrorEnvelope.model_validate_json(delete.content).error.details
        ).templates
    ] == [identity]
    # A new, valid library dependency would require a previously absent template parent.
    alt_url = f"{recipe.org}/variables/{recipe.alternate}"
    alt_variable_tag = api_client.get(alt_url).headers["etag"]
    requires = replacement(
        exportColumn="other_column",
        dependsOn={
            "kind": "answered",
            "question": str(recipe.parent),
        },
    )
    edit = api_client.put(alt_url, json=requires, headers={"If-Match": alt_variable_tag})
    assert edit.status_code == 409, edit.text
    blockers = LibraryBlockers.model_validate(
        ErrorEnvelope.model_validate_json(edit.content).error.details
    )
    assert [str(t.id) for t in blockers.templates] == [alt_id]
    assert {i.kind for i in blockers.issues} == {"parent_missing"}
    assert (
        api_client.delete(
            f"{recipe.org}/templates/{alt_id}", headers={"If-Match": alt_tag}
        ).status_code
        == 204
    )
    assert api_client.delete(alt_url, headers={"If-Match": alt_variable_tag}).status_code == 204
    assert (
        api_client.delete(
            f"{recipe.org}/templates/{identity}", headers={"If-Match": tag}
        ).status_code
        == 204
    )


def draft(client: TestClient, recipe: Recipe, identity: str, code: str) -> FormVersionDetail:
    response = client.post(
        f"/v1/projects/{recipe.tenant.project}/forms",
        json={
            "code": code,
            "name": "Copied draft",
            "template_id": identity,
        },
    )
    assert response.status_code == 201, response.text
    return FormVersionDetail.model_validate_json(response.content)


def test_start_form_copies_current_variables_and_keeps_old_draft(
    api_client: TestClient, signer: Signer, recipe: Recipe
) -> None:
    identity, tag = create_template(api_client, recipe, recipe.parent, recipe.child)
    sign_in(api_client, signer, recipe.tenant.users["manager"])
    first = draft(api_client, recipe, identity, "first-copy")
    questions = ROWS.validate_python(first.definition["questions"])
    assert [q["id"] for q in questions] == ["parent", "child"]
    assert questions[1]["dependsOn"] == {
        "kind": "all",
        "of": [{"kind": "equals", "question": "parent", "option": "yes"}],
    }
    dynamic = questions[1]["dynamicFrom"]
    assert isinstance(dynamic, dict)
    assert dynamic["question"] == "parent"
    source_tags = [DOC.validate_python(q["librarySource"]) for q in questions]
    assert [q["variableId"] for q in source_tags] == [str(recipe.parent), str(recipe.child)]
    assert source_tags[0]["copiedAt"] == source_tags[1]["copiedAt"]
    assert all(q["copiedRevision"] == 1 and q["edited"] is False for q in source_tags)
    assert first.schema_version == 3
    assert first.state == "draft"
    sign_in(api_client, signer, recipe.tenant.users["owner"])
    path = f"{recipe.org}/variables/{recipe.parent}"
    edit = api_client.put(
        path,
        json=replacement(
            kind="one",
            label="Changed wording",
            options=[
                {"code": "yes", "label": "Yes"},
                {"code": "no", "label": "No"},
            ],
        ),
        headers={"If-Match": api_client.get(path).headers["etag"]},
    )
    assert edit.status_code == 200, edit.text
    detail = api_client.get(f"{recipe.org}/templates/{identity}")
    assert detail.headers["etag"] == tag
    second = draft(api_client, recipe, identity, "second-copy")
    second_questions = ROWS.validate_python(second.definition["questions"])
    assert second_questions[0]["label"] == "Changed wording"
    assert DOC.validate_python(second_questions[0]["librarySource"])["copiedRevision"] == 2
    assert (
        api_client.delete(
            f"{recipe.org}/templates/{identity}", headers={"If-Match": tag}
        ).status_code
        == 204
    )
    original = api_client.get(f"/v1/projects/{recipe.tenant.project}/form-versions/first-copy-v1")
    assert FormVersionDetail.model_validate_json(original.content) == first
    forms = f"/v1/projects/{recipe.tenant.project}/forms"
    for extra in (
        {},
        {"definition": first.definition, "template_id": identity},
        {"template_id": None},
    ):
        assert (
            api_client.post(forms, json={"code": "bad-source", "name": "Bad", **extra}).status_code
            == 422
        )
    assert (
        api_client.post(
            forms, json={"code": "gone", "name": "Gone", "template_id": identity}
        ).status_code
        == 404
    )


def race(
    recipe: Recipe, first: TextClause, params: dict[str, object], second: Callable[[], None]
) -> None:
    """Commit a restricted-role write only after the other request reaches the same DB lock."""

    async def run() -> None:
        engine = create_async_engine(connection_url())
        try:
            async with engine.begin() as tx:
                await tx.execute(
                    text("SELECT set_config('fieldmaps.user_id',:user,true)"),
                    {"user": str(recipe.tenant.users["owner"])},
                )
                await tx.execute(first, params)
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

    anyio.run(run)


def test_start_waits_for_template_replacement(api_client: TestClient, recipe: Recipe) -> None:
    identity, _ = create_template(api_client, recipe, recipe.parent, recipe.child)

    def start() -> None:
        created = draft(api_client, recipe, identity, "race-copy")
        questions = ROWS.validate_python(created.definition["questions"])
        assert [q["id"] for q in questions] == ["parent"]

    race(
        recipe,
        text("""
        SELECT fieldmaps_private.replace_library_template(:org,:id,:id,1,CAST(:body AS jsonb))
        """),
        {
            "org": recipe.tenant.org,
            "id": UUID(identity),
            "body": json.dumps(recipe.body(recipe.parent)),
        },
        start,
    )


def test_template_save_waits_for_variable_delete(api_client: TestClient, recipe: Recipe) -> None:
    def save() -> None:
        result = api_client.post(recipe.org + "/templates", json=recipe.body(recipe.alternate))
        assert result.status_code == 422, result.text
        assert "reference_unavailable" in result.text

    race(
        recipe,
        text("""
        SELECT fieldmaps_private.delete_library_variable(:org,NULL,:id,:id,1)
        """),
        {"org": recipe.tenant.org, "id": recipe.alternate},
        save,
    )


def test_start_waits_for_current_variable_revision(api_client: TestClient, recipe: Recipe) -> None:
    identity, _ = create_template(api_client, recipe, recipe.parent, recipe.child)

    def start() -> None:
        created = draft(api_client, recipe, identity, "revision-copy")
        questions = ROWS.validate_python(created.definition["questions"])
        assert questions[0]["label"] == "Updated under lock"
        assert DOC.validate_python(questions[0]["librarySource"])["copiedRevision"] == 2
        assert DOC.validate_python(questions[1]["librarySource"])["copiedRevision"] == 1

    race(
        recipe,
        text("""
        SELECT fieldmaps_private.replace_library_variable(:org,NULL,:id,:id,1,CAST(:body AS jsonb))
        """),
        {
            "org": recipe.tenant.org,
            "id": recipe.parent,
            "body": json.dumps(
                replacement(
                    kind="one",
                    label="Updated under lock",
                    options=[{"code": "yes", "label": "Yes"}, {"code": "no", "label": "No"}],
                )
            ),
        },
        start,
    )


def test_waiting_template_save_refuses_same_revision(
    api_client: TestClient, recipe: Recipe
) -> None:
    identity, tag = create_template(api_client, recipe, recipe.parent, recipe.child)

    def replace() -> None:
        response = api_client.put(
            f"{recipe.org}/templates/{identity}",
            json=recipe.body(recipe.alternate),
            headers={"If-Match": tag},
        )
        assert response.status_code == 412, response.text

    race(
        recipe,
        text("""
        SELECT fieldmaps_private.replace_library_template(:org,:id,:id,1,CAST(:body AS jsonb))
        """),
        {
            "org": recipe.tenant.org,
            "id": UUID(identity),
            "body": json.dumps(recipe.body(recipe.parent)),
        },
        replace,
    )
    saved = api_client.get(f"{recipe.org}/templates/{identity}")
    assert DOC.validate_json(saved.content)["variable_ids"] == [str(recipe.parent)]


def test_corrupt_reference_data_refuses_draft_without_inserting_form(
    api_client: TestClient, recipe: Recipe
) -> None:
    # Direct operator fixture deliberately violates the closure, as application roles cannot.
    identity = uuid4()
    admin_sql(
        "INSERT INTO fieldmaps.form_templates(id,level,organization_id,name,description,round) "
        "VALUES(:'id','organization',:'org','Broken','','standard'); "
        "INSERT INTO fieldmaps.form_template_variables(template_id,position,variable_id) "
        "VALUES(:'id',0,:'child');",
        f"id={identity}",
        f"org={recipe.tenant.org}",
        f"child={recipe.child}",
    )
    response = api_client.post(
        f"/v1/projects/{recipe.tenant.project}/forms",
        json={
            "code": "broken-copy",
            "name": "Broken copy",
            "template_id": str(identity),
        },
    )
    assert response.status_code == 422, response.text
    assert ErrorEnvelope.model_validate_json(response.content).error.code == "library_invalid"
    assert (
        admin_sql(
            "SELECT count(*) FROM fieldmaps.forms "
            "WHERE project_id=:'project' AND code='broken-copy';",
            f"project={recipe.tenant.project}",
        )
        == "0"
    )
