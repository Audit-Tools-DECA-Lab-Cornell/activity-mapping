import pytest
from fastapi.testclient import TestClient

from fieldmaps_api.domain.form_definition import FORM_SCHEMA_VERSION
from fieldmaps_api.form_schemas import FormSet, FormSetSummary
from tests.tenant_fixtures import Tenant
from tests.test_workspace_api import start_inventory, tenant

__all__ = ["tenant"]


def test_form_set_routes_require_sign_in(validation_client: TestClient) -> None:
    validation_client.headers.pop("Authorization", None)
    url = "/v1/projects/10000000-0000-4000-8000-000000000002/form-sets"
    assert validation_client.get(url).status_code == 401
    assert validation_client.post(url, json={"source_version": "play-v1"}).status_code == 401


@pytest.mark.integration
def test_manager_saves_lists_and_reads_the_same_form_set(
    api_client: TestClient, tenant: Tenant
) -> None:
    base = f"/v1/projects/{tenant.project}"
    draft = start_inventory(api_client, base)
    headers = {"If-Match": draft.etag}
    payload = {"source_version": draft.code}

    saved = api_client.post(f"{base}/form-sets", headers=headers, json=payload)
    assert saved.is_success, saved.text
    summary = FormSetSummary.model_validate_json(saved.content)
    replay = api_client.post(f"{base}/form-sets", headers=headers, json=payload)
    assert FormSetSummary.model_validate_json(replay.content) == summary

    listed = api_client.get(f"{base}/form-sets")
    assert listed.json() == [saved.json()]
    response = api_client.get(f"{base}/form-sets/{summary.id}")
    detail = FormSet.model_validate_json(response.content)
    assert detail.definition == draft.definition
    assert detail.schema_version == FORM_SCHEMA_VERSION
