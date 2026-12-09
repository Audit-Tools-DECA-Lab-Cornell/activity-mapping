from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import HttpUrl, ValidationError

from fieldmaps_api.config import Settings
from fieldmaps_api.main import create_app

WEB = "https://fieldmaps-web.invalid"
PREFLIGHT = {
    "Origin": WEB,
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "authorization,content-type",
}
PACKAGES = "/v1/projects/10000000-0000-4000-8000-000000000002/packages"


def test_a_named_origin_may_preflight_a_package_upload() -> None:
    client = TestClient(create_app(Settings(browser_origins=(HttpUrl(WEB),))))

    response = client.options(PACKAGES, headers=PREFLIGHT)

    assert len(response.headers["x-request-id"]) == 32
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == WEB


def test_a_named_origin_may_preflight_a_profile_update() -> None:
    client = TestClient(create_app(Settings(browser_origins=(HttpUrl(WEB),))))

    response = client.options(
        "/v1/me", headers={**PREFLIGHT, "Access-Control-Request-Method": "PATCH"}
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == WEB


def test_an_unnamed_origin_is_not_allowed() -> None:
    client = TestClient(create_app(Settings(browser_origins=(HttpUrl(WEB),))))

    response = client.options(
        PACKAGES, headers={**PREFLIGHT, "Origin": "https://elsewhere.invalid"}
    )

    assert "access-control-allow-origin" not in response.headers


def test_without_configured_origins_nothing_is_allowed() -> None:
    # The default is a closed door: an API reachable from any page is not the default anyone
    # should get by forgetting to configure one.
    client = TestClient(create_app(Settings()))

    response = client.options(PACKAGES, headers=PREFLIGHT)

    assert "access-control-allow-origin" not in response.headers


PREVIEW_CONFIGS = ("config.local.json", "config.hosted.json", "config.render.json")
PREVIEW = "https://deca-mark-git-master-audit-tools-web-apps-deca-lab-at-cornell.vercel.app"
# A one-character branch makes this generated label exactly 63 characters.
RENAMED_PREVIEW = "https://activity-mapping-git-x-audit-tools-web-apps-deca-lab-at-cornell.vercel.app"


def previewing_app(config: str, *, added_origin: str | None = None) -> TestClient:
    """Exercise the shipped CORS settings without loading hosted database credentials."""
    deployed = Settings.model_validate_json((Path(__file__).parents[1] / config).read_bytes())
    origins = deployed.browser_origins
    if added_origin is not None:
        origins = (*origins, HttpUrl(added_origin))
    cors_only = Settings(
        browser_origins=origins,
        browser_origin_pattern=deployed.browser_origin_pattern,
    )
    return TestClient(create_app(cors_only))


@pytest.mark.parametrize("config", PREVIEW_CONFIGS)
def test_legacy_previews_keep_their_existing_preflight_access(config: str) -> None:
    client = previewing_app(config)
    for origin in (PREVIEW, PREVIEW.replace("deca-mark-", "decamark-")):
        response = client.options(PACKAGES, headers={**PREFLIGHT, "Origin": origin})

        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin


@pytest.mark.parametrize("config", PREVIEW_CONFIGS)
def test_a_renamed_preview_origin_must_be_named_explicitly(config: str) -> None:
    headers = {**PREFLIGHT, "Origin": RENAMED_PREVIEW}

    unnamed = previewing_app(config).options(PACKAGES, headers=headers)
    named = previewing_app(config, added_origin=RENAMED_PREVIEW).options(PACKAGES, headers=headers)

    assert unnamed.status_code == 400
    assert "access-control-allow-origin" not in unnamed.headers
    assert named.status_code == 200
    assert named.headers["access-control-allow-origin"] == RENAMED_PREVIEW


@pytest.mark.parametrize("config", PREVIEW_CONFIGS)
def test_the_pattern_matches_the_whole_origin_and_not_a_prefix(config: str) -> None:
    # The classic CORS regex hole: a host that merely starts or ends with the real one.
    impostors = (
        f"{PREVIEW}.evil.invalid",
        "https://evil.invalid/https://decamark-git-x-audit-tools-web-apps-deca-lab-at-cornell.vercel.app",
        "https://decamark-git-x-audit-tools-web-apps-deca-lab-at-cornell.vercel.app.evil.invalid",
        "https://activity-mapping-git-x-someone-else.vercel.app",
        "https://activity-mappingx-git-x-audit-tools-web-apps-deca-lab-at-cornell.vercel.app.evil.invalid",
    )
    client = previewing_app(config)
    for origin in impostors:
        response = client.options(PACKAGES, headers={**PREFLIGHT, "Origin": origin})

        assert "access-control-allow-origin" not in response.headers, origin


def test_a_pattern_the_engine_cannot_compile_is_refused_at_startup() -> None:
    with pytest.raises(ValidationError, match="not a valid regular expression"):
        Settings(browser_origin_pattern="https://decamark-[")


def test_browser_can_read_sanitized_unexpected_errors() -> None:
    app = create_app(Settings(browser_origins=(HttpUrl(WEB),)))

    @app.get("/failure")
    async def fail() -> None:
        message = "private failure"
        raise RuntimeError(message)

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/failure", headers={"Origin": WEB})
    assert response.status_code == 500
    assert response.headers["access-control-allow-origin"] == WEB
    assert "x-request-id" in response.headers["access-control-expose-headers"].lower()
    assert response.headers["x-request-id"]
    assert "private failure" not in response.text


@pytest.mark.parametrize("config", ["config.render.json", "config.hosted.json"])
def test_deployed_configurations_keep_the_old_web_host_beside_the_new_one(config: str) -> None:
    # Keep CORS working on either production host, including when a redirect is rolled back.
    client = previewing_app(config)
    for origin in ("https://decamark.vercel.app", "https://activity-mapping.vercel.app"):
        response = client.options(PACKAGES, headers={**PREFLIGHT, "Origin": origin})

        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin
