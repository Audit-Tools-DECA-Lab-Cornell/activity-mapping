"""Context authorization precedes every library operation."""

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from fieldmaps_api.domain.library import invalid, validate_settings
from fieldmaps_api.errors import NotFoundError, RoleRequiredError, StorageUnavailableError
from fieldmaps_api.library_preconditions import require_variable_etag
from fieldmaps_api.library_schemas import (
    CreatedVariable,
    Library,
    Variable,
    VariableReplace,
    VariablesCreate,
    VariablesCreated,
    VariableUsage,
)
from fieldmaps_api.queries import tenancy as tq
from fieldmaps_api.repositories import library as db
from fieldmaps_api.repositories import tenancy
from fieldmaps_api.services.tenancy import project as read_project
from fieldmaps_api.tenancy_schemas import Organization


async def context(
    session: AsyncSession, scope_id: UUID, *, project: bool
) -> tuple[UUID, UUID | None, bool]:
    await session.execute(text("SELECT fieldmaps_private.assert_active_user()"))
    if project:
        p = await read_project(session, scope_id)
        if p.role not in {"manager", "viewer"}:
            message = "Viewer or manager access required"
            raise RoleRequiredError(message)
        return p.organization_id, p.project_id, p.role == "manager"
    await tenancy.one(session, tq.ORG, Organization, {"id": scope_id})
    await tenancy.require_manager(session, tq.ORG_MANAGER, scope_id)
    return scope_id, None, True


async def read(session: AsyncSession, scope_id: UUID, *, project: bool) -> Library:
    org, project_id, _ = await context(session, scope_id, project=project)
    return await db.read(session, org, project_id)


async def detail(
    session: AsyncSession, scope_id: UUID, item_id: UUID, *, project: bool
) -> Variable:
    org, project_id, _ = await context(session, scope_id, project=project)
    item = await db.variable(session, org, project_id, item_id)
    if item is None:
        message = "Variable not found"
        raise NotFoundError(message)
    return item


async def usage(
    session: AsyncSession, scope_id: UUID, item_id: UUID, *, project: bool
) -> VariableUsage:
    org, project_id, manager = await context(session, scope_id, project=project)
    item = await db.variable(session, org, project_id, item_id)
    if item is None:
        message = "Variable not found"
        raise NotFoundError(message)
    can_edit = False
    if item.level == "organization":
        result = await session.execute(tq.ORG_MANAGER, {"id": org})
        can_edit = result.scalar_one() is True
    elif item.level in {"project", "site"}:
        can_edit = manager
    return await db.usage(session, org, project_id, item, can_edit=can_edit)


async def delete_variable(
    session: AsyncSession, scope_id: UUID, item_id: UUID, if_match: str | None, *, project: bool
) -> None:
    org, project_id, expected = await write_target(
        session, scope_id, item_id, if_match, project=project
    )
    await db.delete_variable(session, org, project_id, item_id, expected)


async def write_target(
    session: AsyncSession, scope_id: UUID, item_id: UUID, if_match: str | None, *, project: bool
) -> tuple[UUID, UUID | None, tuple[UUID, int]]:
    org, project_id, manager = await context(session, scope_id, project=project)
    if not manager:
        msg = "Manager access required"
        raise RoleRequiredError(msg)
    item = await db.variable(session, org, project_id, item_id)
    if item is None:
        msg = "Variable not found"
        raise NotFoundError(msg)
    if item.level == "universal":
        msg = "Universal variables are read only"
        raise RoleRequiredError(msg)
    if item.level == "organization":
        await tenancy.require_manager(session, tq.ORG_MANAGER, org)
    return org, project_id, require_variable_etag(if_match)


async def create_variables(
    session: AsyncSession, scope_id: UUID, payload: VariablesCreate, *, project: bool
) -> VariablesCreated:
    org, project_id, manager = await context(session, scope_id, project=project)
    if not manager or (not project and any(i.level != "organization" for i in payload.items)):
        message = "Write access required for the destination library"
        raise RoleRequiredError(message)
    if any(i.level == "organization" for i in payload.items):
        await tenancy.require_manager(session, tq.ORG_MANAGER, org)
    for index, item in enumerate(payload.items):
        if (item.level == "site") != (item.site_id is not None) or (
            "site_id" in item.model_fields_set and item.site_id is None
        ):
            raise invalid(["items", index, "site_id"])
        validate_settings(item, index)
    ids = await db.create_variables(session, org, project_id, payload)
    created: list[CreatedVariable] = []
    for item, identity in zip(payload.items, ids, strict=True):
        entity = await db.variable(session, org, project_id, identity)
        if entity is None:
            raise StorageUnavailableError
        created.append(CreatedVariable(client_key=item.client_key, variable=entity))
    return VariablesCreated(variables=created)


async def replace_variable(  # noqa: PLR0913 - route scope, entity and its precondition
    session: AsyncSession,
    scope_id: UUID,
    item_id: UUID,
    payload: VariableReplace,
    if_match: str | None,
    *,
    project: bool,
) -> Variable:
    org, project_id, expected = await write_target(
        session, scope_id, item_id, if_match, project=project
    )
    validate_settings(payload)
    await db.replace_variable(session, (org, project_id), item_id, expected, payload)
    entity = await db.variable(session, org, project_id, item_id)
    if entity is None:
        raise StorageUnavailableError
    return entity
