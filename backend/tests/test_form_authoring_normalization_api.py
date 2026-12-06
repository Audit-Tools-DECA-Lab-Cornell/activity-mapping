"""Current draft write normalization through the real API on an isolated rehearsal DB."""

import json
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import JsonValue, TypeAdapter

from fieldmaps_api.domain.forms import FormDefinition
from fieldmaps_api.form_schemas import FormVersionDetail
from tests.local_database import admin_sql, disposable_database_selected
from tests.tenant_fixtures import Tenant
from tests.test_form_authoring_normalization import historical_definition
from tests.test_workspace_api import tenant

pytestmark = pytest.mark.integration
__all__ = ["tenant"]


def assert_authored(detail: FormVersionDetail) -> None:
    parsed = FormDefinition.model_validate(detail.definition)
    assert parsed.column_naming == "questionId"
    assert all(question.export_column == question.id for question in parsed.questions)
    dynamic = parsed.questions[1].dynamic_from
    assert dynamic is not None
    assert {group.export_column for group in dynamic.sets.values()} == {"detail"}


def test_copied_historical_form_publishes_without_editor_save_and_keeps_source(
    api_client: TestClient, tenant: Tenant
) -> None:
    # Given an immutable synthetic schema 3 publication with historical column mappings.
    assert disposable_database_selected(), "Historical fixture is restricted to disposable DB"
    source = historical_definition() | {"version": "historical-v1"}
    questions = source["questions"]
    assert isinstance(questions, list)
    assert isinstance(questions[0], dict)
    questions[0]["exportColumn"] = "Legacy_Detail"
    source["knownExportCollisions"] = ["Legacy_Detail"]
    source_form, source_version = uuid4(), uuid4()
    admin_sql(
        "INSERT INTO fieldmaps.forms(id,organization_id,project_id,code,name) "
        "VALUES(:'source_form',:'org',:'project','historical','Historical fixture'); "
        "INSERT INTO fieldmaps.form_versions(id,organization_id,project_id,form_id,version,"
        "code,definition,state,schema_version,published_at) "
        "VALUES(:'source_version',:'org',:'project',:'source_form',1,'historical-v1',"
        ":'definition'::jsonb,'published',3,now());",
        *tenant.variables(),
        f"source_form={source_form}",
        f"source_version={source_version}",
        f"definition={json.dumps(source)}",
    )
    base = f"/v1/projects/{tenant.project}"
    before = FormVersionDetail.model_validate_json(
        api_client.get(base + "/form-versions/historical-v1").content
    )
    # When a manager copies it and publishes directly without opening/saving the editor.
    response = api_client.post(base + "/forms/historical/versions", json={})
    assert response.status_code == 201, response.text
    copied = FormVersionDetail.model_validate_json(response.content)
    assert_authored(copied)
    published = api_client.post(
        base + f"/form-versions/{copied.code}/publish", headers={"If-Match": copied.etag}
    )
    # Then stored copy provenance is complete and the original published JSON/revision are exact.
    assert published.status_code == 200, published.text
    assert_authored(FormVersionDetail.model_validate_json(published.content))
    original = api_client.get(base + "/form-versions/historical-v1")
    assert FormVersionDetail.model_validate_json(original.content) == before
    assert before.definition == source
    assert "columnNaming" not in before.definition


def test_create_and_revision_checked_update_normalize_at_write_boundary(
    api_client: TestClient, tenant: Tenant
) -> None:
    # Given a draft created from old mappings through the real current-schema API.
    base = f"/v1/projects/{tenant.project}"
    source = historical_definition()
    response = api_client.post(
        base + "/forms",
        json={
            "code": "authored",
            "name": "Authored fixture",
            "definition": source,
        },
    )
    assert response.status_code == 201, response.text
    draft = FormVersionDetail.model_validate_json(response.content)
    assert_authored(draft)
    # When an update supplies stale mappings even with an explicit provenance marker.
    url = base + f"/form-versions/{draft.code}"
    saved = api_client.put(
        url,
        headers={"If-Match": draft.etag},
        json={
            "definition": source | {"columnNaming": "questionId"},
        },
    )
    # Then normalization precedes validation/storage and ETag/revision protection remains active.
    assert saved.status_code == 200, saved.text
    current = FormVersionDetail.model_validate_json(saved.content)
    assert_authored(current)
    assert current.revision == draft.revision + 1
    stale = api_client.put(url, headers={"If-Match": draft.etag}, json={"definition": source})
    assert stale.status_code == 412, stale.text
    assert FormVersionDetail.model_validate_json(api_client.get(url).content) == current


@pytest.mark.parametrize("name", ["janet-test-v1", "janet-inventory-v1"])
def test_created_and_copied_templates_preserve_observer_role(
    api_client: TestClient, tenant: Tenant, name: str
) -> None:
    path = Path(__file__).resolve().parents[2] / "contracts/forms" / f"{name}.json"
    definition = TypeAdapter(dict[str, JsonValue]).validate_json(path.read_bytes())
    base = f"/v1/projects/{tenant.project}"
    created = api_client.post(
        base + "/forms",
        json={"code": "observer-study", "name": "Observer study", "definition": definition},
    )
    assert created.status_code == 201, created.text
    detail = FormVersionDetail.model_validate_json(created.content)
    observer = next(
        item
        for item in FormDefinition.model_validate(detail.definition).questions
        if item.id == "observer_initials"
    )
    assert observer.role == "observer"
    assert observer.export_column == "observer_initials"
    published = api_client.post(
        base + f"/form-versions/{detail.code}/publish", headers={"If-Match": detail.etag}
    )
    assert published.status_code == 200, published.text
    copied = api_client.post(base + "/forms/observer-study/versions", json={})
    assert copied.status_code == 201, copied.text
    copy = FormVersionDetail.model_validate_json(copied.content)
    copied_observer = next(
        item
        for item in FormDefinition.model_validate(copy.definition).questions
        if item.id == "observer_initials"
    )
    assert copied_observer == observer
    assert (
        FormVersionDetail.model_validate_json(
            api_client.get(base + f"/form-versions/{copy.code}").content
        )
        == copy
    )


def test_submitted_dynamic_column_collision_keeps_existing_draft(
    api_client: TestClient, tenant: Tenant
) -> None:
    base = f"/v1/projects/{tenant.project}"
    source = historical_definition()
    forms = f"{base}/forms"
    created = api_client.post(
        forms, json={"code": "column-check", "name": "Column check", "definition": source}
    )
    assert created.status_code == 201, created.text
    detail = FormVersionDetail.model_validate_json(created.content)
    url = f"{base}/form-versions/{detail.code}"

    questions = source["questions"]
    assert isinstance(questions, list)
    assert isinstance(questions[0], dict)
    questions[0]["exportColumn"] = "Old_A"
    source["knownExportCollisions"] = ["Old_A"]
    for response in (
        api_client.post(
            forms, json={"code": "duplicate", "name": "Column check", "definition": source}
        ),
        api_client.post(f"{forms}/column-check/versions", json={"definition": source}),
        api_client.put(url, json={"definition": source}, headers={"If-Match": detail.etag}),
    ):
        assert response.status_code == 422, response.text
        assert 'Duplicate export column "Old_A"' in response.json()["error"]["message"]
    assert FormVersionDetail.model_validate_json(api_client.get(url).content) == detail


@pytest.mark.parametrize("table", ["form_versions", "form_templates"])
def test_form_writes_require_both_schema_three_defaults(
    api_client: TestClient, tenant: Tenant, table: str
) -> None:
    assert disposable_database_selected(), "Changing defaults requires a disposable database"
    url = f"/v1/projects/{tenant.project}/forms"
    body = {"code": "schema-check", "name": "Schema check", "definition": historical_definition()}
    admin_sql(f"ALTER TABLE fieldmaps.{table} ALTER COLUMN schema_version SET DEFAULT 2;")
    try:
        refused = api_client.post(url, json=body)
        assert refused.status_code == 503, refused.text
        assert refused.json()["error"]["code"] == "storage_unavailable"
    finally:
        admin_sql(f"ALTER TABLE fieldmaps.{table} ALTER COLUMN schema_version SET DEFAULT 3;")
    succeeded = api_client.post(url, json=body)
    assert succeeded.status_code == 201, succeeded.text
