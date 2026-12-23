"""Managers schedule service emails to verified members of their project."""

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Annotated, Final
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from fieldmaps_api.deps import Authentication, user_transaction
from fieldmaps_api.email.config import EmailSettings
from fieldmaps_api.email.outbox import (
    Delivery,
    MessageRequest,
    enqueue,
    existing_delivery,
    request_fingerprint,
)
from fieldmaps_api.email.templates import (
    CURRENT_EMAIL_BRAND,
    EmailBrand,
    EmailContent,
    RenderedEmail,
    render,
)
from fieldmaps_api.errors import (
    ERROR_RESPONSES,
    NotFoundError,
    StorageUnavailableError,
    ValidationFailedError,
)
from fieldmaps_api.queries import tenancy as q
from fieldmaps_api.repositories.tenancy import one as read_org
from fieldmaps_api.repositories.tenancy import require_manager
from fieldmaps_api.services.tenancy import project as read_project
from fieldmaps_api.tenancy_schemas import Organization

if TYPE_CHECKING:
    from sqlalchemy import Result


HISTORICAL_PROJECT_EMAIL_BRANDS: Final[tuple[EmailBrand, ...]] = ("Activity Maps", "DECA Mark")


def render_project_email(
    payload: MessageRequest,
    project_name: str,
    url: str,
    *,
    brand: EmailBrand = CURRENT_EMAIL_BRAND,
) -> RenderedEmail:
    """Render a new message or reproduce the exact content used for an older replay."""
    return render(
        EmailContent(
            f"{brand} · {project_name}: {payload.heading}",
            payload.heading,
            (payload.message,),
            kicker=f"{brand.upper()} · {project_name.upper()}",
            action="Open project",
            url=url,
            footnote=f"A {payload.kind} from your {project_name} project team.",
        ),
        brand=brand,
    )


def validate_new_schedule(when: datetime | None) -> None:
    """Apply scheduling limits only to newly accepted requests, never idempotent replays."""
    if when is None:
        return
    now = datetime.now(UTC)
    if when.tzinfo is None or when < now - timedelta(minutes=1) or when > now + timedelta(days=90):
        msg = "Choose a time with a timezone within the next 90 days"
        raise ValidationFailedError(msg, "scheduled_at")


def create_router(
    sessions: async_sessionmaker[AsyncSession],
    authenticate: Authentication,
    settings: EmailSettings,
) -> APIRouter:
    router = APIRouter(responses=ERROR_RESPONSES)

    @router.post(
        "/v1/projects/{project}/emails", operation_id="scheduleProjectEmail", status_code=202
    )
    async def schedule(
        project: UUID, payload: MessageRequest, user: Annotated[UUID, Depends(authenticate)]
    ) -> Delivery:
        async with user_transaction(sessions, user) as session:
            await require_manager(session, q.PROJECT_MANAGER, project)
            if not settings.enabled or settings.sandbox:
                msg = "Email delivery is not available"
                raise StorageUnavailableError(msg)
            when = payload.scheduled_at
            record = await read_project(session, project)
            org = await read_org(session, q.ORG, Organization, {"id": record.organization_id})
            result: Result[tuple[str | None]] = await session.execute(
                text("SELECT fieldmaps_private.email_recipient(:project, :recipient)"),
                {"project": project, "recipient": payload.recipient_user_id},
            )
            recipient = result.scalar_one_or_none()
            if recipient is None:
                msg = "Choose an active project member with a verified email address"
                raise ValidationFailedError(msg, "recipient_user_id")
            url = f"{str(settings.app_url).rstrip('/')}/o/{org.slug}/p/{record.code}"
            message = render_project_email(payload, record.name, url)
            # Existing rows can retain only the digest after their delivery content is scrubbed.
            legacy_fingerprints = tuple(
                request_fingerprint(
                    recipient=recipient,
                    kind=payload.kind,
                    message=render_project_email(payload, record.name, url, brand=brand),
                    project_id=project,
                    scheduled_at=when,
                )
                for brand in HISTORICAL_PROJECT_EMAIL_BRANDS
            )
            replay = await existing_delivery(
                session,
                created_by=user,
                dedupe_key=payload.idempotency_key,
                recipient=recipient,
                kind=payload.kind,
                message=message,
                project_id=project,
                scheduled_at=when,
                legacy_fingerprints=legacy_fingerprints,
            )
            if replay is not None:
                return replay
            validate_new_schedule(when)
            return await enqueue(
                session,
                created_by=user,
                recipient=recipient,
                kind=payload.kind,
                message=message,
                dedupe_key=payload.idempotency_key,
                project_id=project,
                recipient_user_id=payload.recipient_user_id,
                scheduled_at=when,
                legacy_fingerprints=legacy_fingerprints,
            )

    @router.get("/v1/projects/{project}/emails", operation_id="listProjectEmails")
    async def deliveries(
        project: UUID, user: Annotated[UUID, Depends(authenticate)]
    ) -> list[Delivery]:
        async with user_transaction(sessions, user) as session:
            await require_manager(session, q.PROJECT_MANAGER, project)
            if not settings.enabled:
                msg = "Email delivery is not available"
                raise StorageUnavailableError(msg)
            result: Result[tuple[str]] = await session.execute(
                text("""SELECT row_to_json(e)::text
                FROM fieldmaps_private.email_outbox e WHERE project_id = :project
                ORDER BY created_at DESC, id DESC LIMIT 100"""),
                {"project": project},
            )
            return [Delivery.model_validate_json(row) for row in result.scalars()]

    @router.delete(
        "/v1/projects/{project}/emails/{delivery}",
        operation_id="cancelProjectEmail",
        status_code=204,
    )
    async def cancel(
        project: UUID, delivery: UUID, user: Annotated[UUID, Depends(authenticate)]
    ) -> Response:
        async with user_transaction(sessions, user) as session:
            await require_manager(session, q.PROJECT_MANAGER, project)
            if not settings.enabled:
                msg = "Email delivery is not available"
                raise StorageUnavailableError(msg)
            result = await session.execute(
                text("""UPDATE fieldmaps_private.email_outbox
                SET status = 'cancelled', recipient = '', subject = '', html = '', plain_text = ''
                WHERE id = :id AND project_id = :project AND status = 'queued' RETURNING id"""),
                {"id": delivery, "project": project},
            )
            if result.scalar_one_or_none() is None:
                msg = "No queued email was found"
                raise NotFoundError(msg)
        return Response(status_code=204)

    return router
