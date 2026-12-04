import json
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from pydantic import BaseModel, JsonValue
from sqlalchemy.ext.asyncio import AsyncSession

from fieldmaps_api.domain.form_definition import FORM_SCHEMA_VERSION
from fieldmaps_api.errors import StorageUnavailableError
from fieldmaps_api.form_schema_version import require_current_schema
from fieldmaps_api.form_schemas import FormSummary, FormTemplate, FormVersionDetail
from fieldmaps_api.queries import forms as queries

if TYPE_CHECKING:
    from sqlalchemy import Result

class StoredDefinition(BaseModel):
    schema_version: int
    definition: dict[str, JsonValue]


async def require_current_storage(session: AsyncSession) -> None:
    result: Result[tuple[bool]] = await session.execute(queries.SCHEMA_READY)
    if result.scalar_one_or_none() is not True:
        message = f"The database must support form schema {FORM_SCHEMA_VERSION} for form writes"
        raise StorageUnavailableError(message)


class FormRef(BaseModel):
    id: UUID
    code: str
    organization_id: UUID


async def list_forms(session: AsyncSession, project_id: UUID) -> list[FormSummary]:
    result: Result[tuple[str]] = await session.execute(queries.FORMS, {"project": project_id})
    return [FormSummary.model_validate_json(row) for row in result.scalars()]


async def manages_anything(session: AsyncSession) -> bool:
    result: Result[tuple[bool]] = await session.execute(queries.MANAGES_ANYTHING)
    return result.scalar_one()


async def list_templates(session: AsyncSession) -> list[FormTemplate]:
    result: Result[tuple[str]] = await session.execute(queries.TEMPLATES)
    return [FormTemplate.model_validate_json(row) for row in result.scalars()]


async def get_version(
    session: AsyncSession, project_id: UUID, code: str
) -> FormVersionDetail | None:
    result: Result[tuple[str]] = await session.execute(
        queries.VERSION, {"project": project_id, "code": code}
    )
    data = result.scalar_one_or_none()
    return None if data is None else FormVersionDetail.model_validate_json(data)


async def get_form(session: AsyncSession, project_id: UUID, code: str) -> FormRef | None:
    result: Result[tuple[str]] = await session.execute(
        queries.FORM, {"project": project_id, "code": code}
    )
    data = result.scalar_one_or_none()
    return None if data is None else FormRef.model_validate_json(data)


async def latest_definition(session: AsyncSession, form_id: UUID) -> dict[str, JsonValue] | None:
    result: Result[tuple[str]] = await session.execute(queries.LATEST_DEFINITION, {"form": form_id})
    data = result.scalar_one_or_none()
    if data is None:
        return None
    stored = StoredDefinition.model_validate_json(data)
    require_current_schema(stored.schema_version)
    return stored.definition


async def next_version(session: AsyncSession, form_id: UUID) -> int:
    result: Result[tuple[int]] = await session.execute(queries.NEXT_VERSION, {"form": form_id})
    return result.scalar_one()


async def insert_form(
    session: AsyncSession, project_id: UUID, organization_id: UUID, code: str, name: str
) -> UUID:
    form_id = uuid4()
    await session.execute(
        queries.CREATE_FORM,
        {
            "id": form_id,
            "organization": organization_id,
            "project": project_id,
            "code": code,
            "name": name,
        },
    )
    return form_id


async def insert_draft(  # noqa: PLR0913 - one row's columns, named at the call site
    session: AsyncSession,
    *,
    project_id: UUID,
    organization_id: UUID,
    form_id: UUID,
    version: int,
    code: str,
    definition: dict[str, JsonValue],
) -> None:
    await require_current_storage(session)
    await session.execute(
        queries.CREATE_DRAFT,
        {
            "id": uuid4(),
            "organization": organization_id,
            "project": project_id,
            "form": form_id,
            "version": version,
            "code": code,
            "definition": json.dumps(definition, sort_keys=True),
            "schema_version": FORM_SCHEMA_VERSION,
        },
    )


async def update_draft(  # noqa: PLR0913, PLR0917 - definition and its atomic precondition
    session: AsyncSession,
    project_id: UUID,
    code: str,
    definition: dict[str, JsonValue],
    version_id: UUID,
    revision: int,
) -> bool:
    await require_current_storage(session)
    result: Result[tuple[UUID]] = await session.execute(
        queries.UPDATE_DRAFT,
        {
            "project": project_id,
            "code": code,
            "definition": json.dumps(definition, sort_keys=True),
            "schema_version": FORM_SCHEMA_VERSION,
            "version_id": version_id,
            "revision": revision,
        },
    )
    return result.scalar_one_or_none() is not None


async def discard_draft(
    session: AsyncSession, project_id: UUID, code: str, version_id: UUID, revision: int
) -> bool:
    result: Result[tuple[UUID]] = await session.execute(
        queries.DISCARD_DRAFT,
        {"project": project_id, "code": code, "version_id": version_id, "revision": revision},
    )
    return result.scalar_one_or_none() is not None


async def publish(session: AsyncSession, project_id: UUID, version_id: UUID, revision: int) -> None:
    await session.execute(
        queries.PUBLISH, {"project": project_id, "id": version_id, "revision": revision}
    )


async def retire(session: AsyncSession, project_id: UUID, version_id: UUID) -> None:
    await session.execute(queries.RETIRE, {"project": project_id, "id": version_id})
