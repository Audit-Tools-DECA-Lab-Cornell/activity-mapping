"""SQL adapters for library operations."""

import json
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from fieldmaps_api.library_schemas import (
    Library,
    Variable,
    VariableReplace,
    VariablesCreate,
    VariableUsage,
)
from fieldmaps_api.queries import library as q

if TYPE_CHECKING:
    from sqlalchemy import Result


async def read(session: AsyncSession, org: UUID, project: UUID | None) -> Library:
    result: Result[tuple[str]] = await session.execute(q.LIBRARY, {"org": org, "project": project})
    return Library.model_validate_json(result.scalar_one())


async def variable(
    session: AsyncSession,
    org: UUID,
    project: UUID | None,
    variable_id: UUID,
) -> Variable | None:
    result: Result[tuple[str]] = await session.execute(
        q.VARIABLE,
        {"org": org, "project": project, "id": variable_id},
    )
    body = result.scalar_one_or_none()
    return Variable.model_validate_json(body) if body is not None else None


async def usage(
    session: AsyncSession,
    org: UUID,
    project: UUID | None,
    item: Variable,
    *,
    can_edit: bool,
) -> VariableUsage:
    result: Result[tuple[str]] = await session.execute(
        q.USAGE,
        {"org": org, "project": project, "id": item.id},
    )
    # Capability is independent of the entity ETag. No reference templates exist until DB-24.
    return VariableUsage.model_validate_json(result.scalar_one()).model_copy(
        update={"can_edit": can_edit},
    )


async def delete_variable(
    session: AsyncSession,
    org: UUID,
    project: UUID | None,
    variable_id: UUID,
    expected: tuple[UUID, int],
) -> None:
    await session.execute(
        q.DELETE_VARIABLE,
        {
            "org": org,
            "project": project,
            "id": variable_id,
            "expected_id": expected[0],
            "revision": expected[1],
        },
    )


async def create_variables(
    session: AsyncSession, org: UUID, project: UUID | None, payload: VariablesCreate
) -> list[UUID]:
    result: Result[tuple[list[UUID]]] = await session.execute(
        q.CREATE_VARIABLES,
        {
            "org": org,
            "project": project,
            "items": json.dumps(
                payload.model_dump(by_alias=True, exclude_unset=True, mode="json")["items"]
            ),
        },
    )
    return result.scalar_one()


async def replace_variable(
    session: AsyncSession,
    scope: tuple[UUID, UUID | None],
    variable_id: UUID,
    expected: tuple[UUID, int],
    payload: VariableReplace,
) -> None:
    await session.execute(
        q.REPLACE_VARIABLE,
        {
            "org": scope[0],
            "project": scope[1],
            "id": variable_id,
            "expected_id": expected[0],
            "revision": expected[1],
            "body": payload.model_dump_json(by_alias=True, exclude_unset=True),
        },
    )
