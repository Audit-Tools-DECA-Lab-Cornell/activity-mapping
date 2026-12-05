import json
from typing import Final
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from fieldmaps_api.errors import ValidationFailedError
from fieldmaps_api.form_preconditions import require_form_etag, revision_conflict
from fieldmaps_api.form_schemas import FormSet, FormSetSummary
from fieldmaps_api.queries.tenancy import PROJECT_MANAGER
from fieldmaps_api.repositories import tenancy
from fieldmaps_api.services import forms

LIST: Final = text("""
    SELECT jsonb_build_object('id',id,'title',title,'source_version',source_version,
        'question_count',jsonb_array_length(definition->'questions'),'created_at',created_at)::text
    FROM fieldmaps.project_form_sets WHERE project_id=:project ORDER BY created_at DESC, id
""")
DETAIL: Final = text("""
    SELECT jsonb_build_object('id',id,'title',title,'source_version',source_version,
        'question_count',jsonb_array_length(definition->'questions'),'created_at',created_at,
        'definition',definition,'schema_version',schema_version)::text
    FROM fieldmaps.project_form_sets WHERE project_id=:project AND id=:id
""")
SAVED: Final = text("""
    SELECT jsonb_build_object('id',id,'title',title,'source_version',source_version,
        'question_count',jsonb_array_length(definition->'questions'),'created_at',created_at)::text
    FROM fieldmaps.project_form_sets WHERE project_id=:project AND source_version_id=:source_id
        AND source_revision=:revision AND source_version=:code
""")


async def list_sets(session: AsyncSession, project: UUID) -> list[FormSetSummary]:
    await tenancy.require_manager(session, PROJECT_MANAGER, project)
    return await tenancy.rows(
        session,
        LIST,
        FormSetSummary,
        {"project": project},
    )


async def get_set(session: AsyncSession, project: UUID, identifier: UUID) -> FormSet:
    await tenancy.require_manager(session, PROJECT_MANAGER, project)
    return await tenancy.one(session, DETAIL, FormSet, {"project": project, "id": identifier})


async def save_set(
    session: AsyncSession, project: UUID, source_code: str, supplied: str | None
) -> FormSetSummary:
    await tenancy.require_manager(session, PROJECT_MANAGER, project)
    source_id, revision = require_form_etag(supplied)
    key: tenancy.Parameters = {
        "project": project,
        "source_id": source_id,
        "revision": revision,
        "code": source_code,
    }
    existing = await tenancy.rows(session, SAVED, FormSetSummary, key)
    if existing:
        return existing[0]

    source = await forms.get_version(session, project, source_code)
    if (source.version_id, source.revision) != (source_id, revision):
        raise revision_conflict()
    if source.question_count == 0:
        message = "A form needs at least one question to save it as a set."
        raise ValidationFailedError(message, field="source_version")
    await session.execute(
        text("""
        INSERT INTO fieldmaps.project_form_sets(
            project_id,source_version_id,source_revision,source_version,title,definition,schema_version
        )
        VALUES (:project,:source_id,:revision,:code,:title,CAST(:definition AS jsonb),:schema)
        ON CONFLICT (project_id,source_version_id,source_revision) DO NOTHING
        """),
        {
            **key,
            "title": source.form_name,
            "definition": json.dumps(source.definition),
            "schema": source.schema_version,
        },
    )
    return await tenancy.one(session, SAVED, FormSetSummary, key)
