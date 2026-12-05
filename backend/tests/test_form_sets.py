from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from fieldmaps_api.domain.form_definition import FORM_SCHEMA_VERSION
from fieldmaps_api.form_preconditions import form_etag
from fieldmaps_api.form_schemas import FormSet, FormSetSummary, FormVersionDetail
from tests.local_database import admin_sql
from tests.signing import Signer
from tests.tenant_fixtures import Tenant, cleanup_tenant, create_tenant, sign_in
from tests.test_workspace_api import error, start_inventory, tenant

__all__ = ["tenant"]


@pytest.fixture
def project_url(tenant: Tenant) -> Iterator[str]:
    yield f"/v1/projects/{tenant.project}"
    admin_sql(
        "DELETE FROM fieldmaps.project_form_sets WHERE project_id=:'project';",
        f"project={tenant.project}",
    )


@pytest.fixture
def other_tenant() -> Iterator[Tenant]:
    other = Tenant.new()
    create_tenant(other)
    try:
        yield other
    finally:
        cleanup_tenant(other)


def edit_inventory(client: TestClient, base: str, draft: FormVersionDetail) -> FormVersionDetail:
    edited = client.put(
        f"{base}/form-versions/{draft.code}",
        headers={"If-Match": draft.etag},
        json={"definition": {**draft.definition, "title": "Revised inventory"}},
    )
    assert edited.status_code == 200, edited.text
    current = FormVersionDetail.model_validate_json(edited.content)
    assert current.revision == draft.revision + 1
    return current


def test_form_set_routes_require_sign_in(validation_client: TestClient) -> None:
    validation_client.headers.pop("Authorization", None)
    url = "/v1/projects/10000000-0000-4000-8000-000000000002/form-sets"
    assert validation_client.get(url).status_code == 401
    assert validation_client.post(url, json={"source_version": "play-v1"}).status_code == 401


@pytest.mark.integration
def test_manager_saves_lists_and_reads_the_same_form_set(
    api_client: TestClient, project_url: str
) -> None:
    draft = start_inventory(api_client, project_url)
    url = f"{project_url}/form-sets"
    headers = {"If-Match": draft.etag}
    payload = {"source_version": draft.code}

    saved = api_client.post(url, headers=headers, json=payload)
    assert saved.is_success, saved.text
    summary = FormSetSummary.model_validate_json(saved.content)
    replay = api_client.post(url, headers=headers, json=payload)
    assert FormSetSummary.model_validate_json(replay.content) == summary

    listed = api_client.get(url)
    assert listed.json() == [saved.json()]
    response = api_client.get(f"{url}/{summary.id}")
    detail = FormSet.model_validate_json(response.content)
    assert detail.definition == draft.definition
    assert detail.schema_version == FORM_SCHEMA_VERSION


@pytest.mark.integration
def test_viewer_and_other_project_manager_cannot_read_or_save_form_sets(
    api_client: TestClient, signer: Signer, tenant: Tenant, other_tenant: Tenant, project_url: str
) -> None:
    url = f"{project_url}/form-sets"
    draft = start_inventory(api_client, project_url)
    payload = {"source_version": draft.code}
    saved = api_client.post(url, headers={"If-Match": draft.etag}, json=payload)
    assert saved.is_success, saved.text
    summary = FormSetSummary.model_validate_json(saved.content)
    current = edit_inventory(api_client, project_url, draft)

    for actor in (tenant.users["viewer"], other_tenant.users["manager"]):
        sign_in(api_client, signer, actor)
        for response in (
            api_client.get(url),
            api_client.get(f"{url}/{summary.id}"),
            api_client.post(url, headers={"If-Match": current.etag}, json=payload),
        ):
            assert response.status_code == 403, response.text
            assert error(response.content).error.code == "role_required"

    sign_in(api_client, signer, tenant.users["manager"])
    assert api_client.get(url).json() == [saved.json()]


@pytest.mark.integration
def test_form_set_save_refuses_invalid_preconditions_without_creating_a_set(
    api_client: TestClient, project_url: str
) -> None:
    url = f"{project_url}/form-sets"
    draft = start_inventory(api_client, project_url)
    current = edit_inventory(api_client, project_url, draft)
    other_version = api_client.get(f"{project_url}/form-versions/shell-v1")
    assert other_version.status_code == 200, other_version.text
    other_id = FormVersionDetail.model_validate_json(other_version.content).version_id
    mismatched = form_etag(other_id, current.revision)

    for etag, status, code in (
        (None, 428, "precondition_required"),
        (f"W/{current.etag}", 428, "precondition_required"),
        (draft.etag, 412, "revision_conflict"),
        (mismatched, 412, "revision_conflict"),
    ):
        refused = api_client.post(
            url,
            headers={"If-Match": etag} if etag is not None else {},
            json={"source_version": draft.code},
        )
        assert refused.status_code == status, refused.text
        assert error(refused.content).error.code == code
        assert api_client.get(url).json() == []
