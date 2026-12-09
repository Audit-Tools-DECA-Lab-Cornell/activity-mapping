import json
from pathlib import Path
from typing import cast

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


# Vercel names a preview deployment <project>-git-<branch>-<team>.vercel.app, so the team slug
# is what makes the pattern safe: nobody outside the team can produce a host that matches it.
PREVIEWS = r"https://(?:deca-?mark|activity-mapping)-[a-z0-9-]+-audit-tools-web-apps-deca-lab-at-cornell\.vercel\.app"
PREVIEW = "https://deca-mark-git-somebranch-audit-tools-web-apps-deca-lab-at-cornell.vercel.app"


def previewing_app() -> TestClient:
    return TestClient(create_app(Settings(browser_origin_pattern=PREVIEWS)))


def test_a_preview_deployment_matching_the_pattern_may_preflight() -> None:
    # The project was deca-mark and is now activity-mapping; decamark (the old production
    # subdomain's spelling) also matches.
    for origin in (
        PREVIEW,
        PREVIEW.replace("deca-mark-", "decamark-"),
        PREVIEW.replace("deca-mark-", "activity-mapping-"),
    ):
        response = previewing_app().options(PACKAGES, headers={**PREFLIGHT, "Origin": origin})

        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin


def test_the_pattern_matches_the_whole_origin_and_not_a_prefix() -> None:
    # The classic CORS regex hole: a host that merely starts or ends with the real one.
    impostors = (
        f"{PREVIEW}.evil.invalid",
        "https://evil.invalid/https://decamark-git-x-audit-tools-web-apps-deca-lab-at-cornell.vercel.app",
        "https://decamark-git-x-audit-tools-web-apps-deca-lab-at-cornell.vercel.app.evil.invalid",
        "https://activity-mapping-git-x-someone-else.vercel.app",
        "https://activity-mappingx-git-x-audit-tools-web-apps-deca-lab-at-cornell.vercel.app.evil.invalid",
    )

    for origin in impostors:
        response = previewing_app().options(PACKAGES, headers={**PREFLIGHT, "Origin": origin})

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
    # The web moves to activity-mapping.vercel.app. decamark.vercel.app keeps working (redirecting)
    # through the cutover, so a browser on either host can still upload and download map packages.
    configuration = cast(
        "dict[str, list[str]]", json.loads((Path(__file__).parents[1] / config).read_text())
    )
    origins = configuration["browser_origins"]

    assert "https://decamark.vercel.app" in origins
    assert "https://activity-mapping.vercel.app" in origins
