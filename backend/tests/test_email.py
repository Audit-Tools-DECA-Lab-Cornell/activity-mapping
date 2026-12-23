"""Email security, provider protocol, and shared-template drift checks."""

import tomllib
from contextlib import nullcontext
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import anyio
import httpx2
import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from fieldmaps_api.email import config, setup_auth
from fieldmaps_api.email.brevo import Brevo, ProviderError
from fieldmaps_api.email.config import EmailSettings
from fieldmaps_api.email.generate import generate
from fieldmaps_api.email.outbox import (
    MessageRequest,
    StoredDelivery,
    enqueue,
    existing_delivery,
    request_fingerprint,
)
from fieldmaps_api.email.templates import AUTH_CONTENT, EmailBrand, EmailContent, render
from fieldmaps_api.errors import ConflictError
from fieldmaps_api.routers.emails import HISTORICAL_PROJECT_EMAIL_BRANDS, render_project_email


def settings() -> EmailSettings:
    return EmailSettings(
        api_key=SecretStr("test-private-key"), sender_email="noreply@example.test", enabled=True
    )


@pytest.fixture
def email_environment(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    """Keep email configuration tests isolated from the real process environment."""
    values: dict[str, str] = {}
    local_os = SimpleNamespace(environ=values)
    monkeypatch.setattr(config, "os", local_os)
    monkeypatch.setattr(setup_auth, "os", local_os)
    return values


@pytest.mark.parametrize(
    ("api_key", "sender", "enabled"),
    [
        ("", "", False),
        ("fake-key", "", False),
        ("", "sender@example.test", False),
        ("fake-key", "sender@example.test", True),
    ],
)
def test_provider_configuration_activates_delivery(
    email_environment: dict[str, str], api_key: str, sender: str, *, enabled: bool
) -> None:
    email_environment.update(BREVO_API_KEY=api_key, BREVO_SENDER_EMAIL=sender)
    assert EmailSettings.from_environment().enabled is enabled


def test_explicit_email_disable_overrides_configured_provider(
    email_environment: dict[str, str],
) -> None:
    email_environment.update(
        BREVO_API_KEY="fake-key", BREVO_SENDER_EMAIL="sender@example.test", EMAIL_ENABLED="false"
    )
    assert not EmailSettings.from_environment().enabled


def test_explicit_email_enable_requires_provider(email_environment: dict[str, str]) -> None:
    email_environment["EMAIL_ENABLED"] = "true"
    with pytest.raises(ValidationError, match="Email delivery requires"):
        EmailSettings.from_environment()


@pytest.mark.parametrize("variable", ["EMAIL_ENABLED", "EMAIL_SANDBOX"])
def test_invalid_email_switch_fails_instead_of_silently_disabling_delivery(
    email_environment: dict[str, str], variable: str
) -> None:
    email_environment[variable] = "typo"
    with pytest.raises(ValidationError, match=variable.removeprefix("EMAIL_").lower()):
        EmailSettings.from_environment()


def test_default_sender_brand_preserves_app_url_and_sender_override(
    email_environment: dict[str, str],
) -> None:
    assert EmailSettings().sender_name == "Activity Mapper"
    defaults = EmailSettings.from_environment()
    assert defaults.sender_name == "Activity Mapper"
    assert str(defaults.app_url) == "https://decamark.vercel.app/"
    email_environment["BREVO_SENDER_NAME"] = "Research team"
    assert EmailSettings.from_environment().sender_name == "Research team"


def test_contour_generated_templates_match_contract() -> None:
    generate(check=True)
    root = Path(__file__).resolve().parents[2]
    # Check every local subject against the generator's source and each Auth placeholder in HTML.
    local_config = tomllib.loads((root / "supabase/config.toml").read_text())
    assert local_config["auth"]["email"]["otp_length"] == 6
    for name, content in AUTH_CONTENT.items():
        notification = name.removesuffix("_notification")
        if notification != name:
            assert (
                local_config["auth"]["email"]["notification"][notification]["subject"]
                == content.subject
            )
        else:
            assert local_config["auth"]["email"]["template"][name]["subject"] == content.subject
        html = (root / f"supabase/templates/{name}.html").read_text()
        assert "Activity Mapper" in content.subject
        assert "ACTIVITY MAPPER" in html
        assert ("{{ .Token }}" in html) == (
            name in {"confirmation", "recovery", "reauthentication"}
        )
        assert ("{{ .ConfirmationURL }}" in html) == (
            name in {"email_change", "invite", "magic_link"}
        )


@pytest.mark.parametrize("theme", ["day", "dusk"])
def test_email_content_is_escaped_and_plaintext_retains_meaning(theme: str) -> None:
    message = EmailContent(
        "Research & <review>",
        "<script>wrong</script>",
        ("<img src=x onerror=alert(1)>",),
        code="ABCD1234",
        action="Join",
        url="https://example.test/invite#t=safe",
    )
    result = render(message, "dusk" if theme == "dusk" else "day")
    assert "<script>" not in result.html
    assert "<img src=x" not in result.html
    assert "&lt;script&gt;" in result.html
    assert "ABCD1234" in result.text
    assert "https://example.test/invite#t=safe" in result.text


@pytest.mark.parametrize("url", ["javascript:alert(1)", "//evil.test", "http://evil.test"])
def test_unsafe_email_actions_are_rejected(url: str) -> None:
    with pytest.raises(ValueError, match="Email actions require"):
        render(replace(AUTH_CONTENT["invite"], url=url))


def test_brevo_request_uses_api_key_and_sandbox_inside_payload_headers() -> None:
    key = uuid4()

    def handler(request: httpx2.Request) -> httpx2.Response:
        assert str(request.url) == "https://api.brevo.com/v3/smtp/email"
        assert request.headers["api-key"] == "test-private-key"
        assert b'"X-Sib-Sandbox":"drop"' in request.content
        assert str(key).encode() in request.content
        assert b'"htmlContent"' in request.content
        assert b'"textContent"' in request.content
        return httpx2.Response(201, json={"messageId": "provider-message"})

    async def exercise() -> None:
        async with httpx2.AsyncClient(transport=httpx2.MockTransport(handler)) as client:
            provider = Brevo(settings().model_copy(update={"sandbox": True}), client)
            assert (
                await provider.send(
                    "observer@example.test", render(AUTH_CONTENT["confirmation"]), key
                )
                == "provider-message"
            )

    anyio.run(exercise)


@pytest.mark.parametrize(
    ("status", "retryable"), [(401, False), (400, False), (429, True), (503, True)]
)
def test_brevo_failures_are_classified_without_leaking_content(
    status: int, *, retryable: bool
) -> None:
    async def exercise() -> None:
        def handler(_request: httpx2.Request) -> httpx2.Response:
            return httpx2.Response(
                status, json={"message": "private address and token"}, headers={"Retry-After": "42"}
            )

        async with httpx2.AsyncClient(transport=httpx2.MockTransport(handler)) as client:
            with pytest.raises(ProviderError) as failure:
                await Brevo(settings(), client).send(
                    "observer@example.test", render(AUTH_CONTENT["confirmation"]), uuid4()
                )
            assert failure.value.retryable is retryable
            assert failure.value.retry_after == 42
            assert str(failure.value) == f"brevo_http_{status}"

    anyio.run(exercise)


def test_brevo_deduplicated_retry_is_a_success() -> None:
    async def exercise() -> None:
        def handler(_request: httpx2.Request) -> httpx2.Response:
            return httpx2.Response(400, json={"code": "duplicate_parameter"})

        async with httpx2.AsyncClient(transport=httpx2.MockTransport(handler)) as client:
            key = UUID("10000000-0000-4000-8000-000000000999")
            assert (
                await Brevo(settings(), client).send(
                    "observer@example.test", render(AUTH_CONTENT["confirmation"]), key
                )
                == f"deduplicated:{key}"
            )

    anyio.run(exercise)


def test_hosted_smtp_setup_maps_all_templates_and_security_notifications(
    email_environment: dict[str, str],
) -> None:
    values = {
        "BREVO_SMTP_SERVER": "smtp-relay.brevo.com",
        "BREVO_SMTP_PORT": "587",
        "BREVO_SMTP_LOGIN": "fake-login",
        "BREVO_SMTP_API_KEY": "fake-smtp-key",
        "BREVO_SENDER_EMAIL": "noreply@example.test",
        "BREVO_SENDER_NAME": "Activity Mapper",
    }
    email_environment.update(values)
    result = setup_auth.configuration()
    assert result["smtp_pass"] == values["BREVO_SMTP_API_KEY"]
    assert result["mailer_otp_length"] == 6
    assert result["mailer_notifications_password_changed_enabled"] is True
    assert result["mailer_notifications_email_changed_enabled"] is True
    assert all(f"mailer_templates_{name}_content" in result for name in AUTH_CONTENT)


@pytest.fixture
def project_email_request() -> MessageRequest:
    return MessageRequest(
        idempotency_key=UUID(int=2),
        recipient_user_id=UUID(int=3),
        kind="notification",
        heading="Project update",
        message="Prepare your field kit.",
    )


@pytest.mark.parametrize(
    ("brand", "fingerprint"),
    [
        ("Activity Maps", "5433c9f482297f762c3c485cd9dc5ef08da536db7855ade7d174cf77fec3afa5"),
        ("DECA Mark", "2181eea087a8946c1021617dab31b528d3c35145c54634434e0fff22aa52c677"),
    ],
)
def test_project_email_preserves_historical_render(
    project_email_request: MessageRequest, brand: EmailBrand, fingerprint: str
) -> None:
    url = "https://example.test/o/qa/p/play"
    legacy = render_project_email(project_email_request, "A & B", url, brand=brand)
    # Fingerprints captured before each rename pin the subject and complete HTML.
    assert (
        request_fingerprint(
            recipient="observer@example.test",
            kind=project_email_request.kind,
            message=legacy,
            project_id=UUID(int=1),
            scheduled_at=None,
        )
        == fingerprint
    )
    assert legacy.text == (
        "Project update\n\nPrepare your field kit.\n\n"
        f"Open project: {url}\n\nA notification from your A & B project team."
    )


def test_project_email_defaults_to_activity_mapper(project_email_request: MessageRequest) -> None:
    current = render_project_email(
        project_email_request, "A & B", "https://example.test/o/qa/p/play"
    )
    assert current.subject == "Activity Mapper · A & B: Project update"
    assert "ACTIVITY MAPPER · A &amp; B" in current.html
    assert "Activity Mapper · Field research, together" in current.html


@pytest.mark.parametrize("stored_brand", ["Activity Mapper", "Activity Maps", "DECA Mark"])
@pytest.mark.parametrize("changed", [False, True])
def test_scrubbed_project_email_matches_both_replay_paths(
    project_email_request: MessageRequest,
    monkeypatch: pytest.MonkeyPatch,
    stored_brand: EmailBrand,
    *,
    changed: bool,
) -> None:
    url = "https://example.test/o/qa/p/play"
    project = UUID(int=1)
    recipient = "observer@example.test"

    def fingerprint(payload: MessageRequest, brand: EmailBrand) -> str:
        return request_fingerprint(
            recipient=recipient,
            kind=payload.kind,
            message=render_project_email(payload, "A & B", url, brand=brand),
            project_id=project,
            scheduled_at=payload.scheduled_at,
        )

    stored = StoredDelivery(
        id=UUID(int=4),
        kind=project_email_request.kind,
        status="sent",
        scheduled_at=datetime(2026, 12, 23, tzinfo=UTC),
        attempts=1,
        last_error=None,
        fingerprint=fingerprint(project_email_request, stored_brand),
    )
    payload = project_email_request
    if changed:
        payload = payload.model_copy(update={"message": "Changed"})
    message = render_project_email(payload, "A & B", url)
    legacy_fingerprints = tuple(
        fingerprint(payload, brand) for brand in HISTORICAL_PROJECT_EMAIL_BRANDS
    )

    async def exercise() -> None:
        # A scrubbed SQL row returns the same digest for a SELECT or an INSERT conflict.
        row = stored.model_dump_json()
        result = SimpleNamespace(scalar_one_or_none=lambda: row, scalar_one=lambda: row)
        async with AsyncSession() as session:
            monkeypatch.setattr(session, "execute", AsyncMock(return_value=result))
            for replay in (existing_delivery, enqueue):
                expectation = (
                    pytest.raises(ConflictError, match="already used with different content")
                    if changed
                    else nullcontext()
                )
                with expectation:
                    delivery = await replay(
                        session,
                        created_by=UUID(int=5),
                        recipient=recipient,
                        kind=payload.kind,
                        message=message,
                        dedupe_key=payload.idempotency_key,
                        project_id=project,
                        scheduled_at=payload.scheduled_at,
                        legacy_fingerprints=legacy_fingerprints,
                    )
                    assert delivery is not None
                    assert (delivery.id, delivery.status) == (stored.id, "sent")

    anyio.run(exercise)
