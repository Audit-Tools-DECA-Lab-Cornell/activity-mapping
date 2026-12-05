from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from fieldmaps_api.deps import Authentication, user_transaction
from fieldmaps_api.errors import ERROR_RESPONSES
from fieldmaps_api.form_schemas import FormSet, FormSetCreate, FormSetSummary, FormTemplate
from fieldmaps_api.services import form_sets, forms


def create_router(
    sessions: async_sessionmaker[AsyncSession], authenticate: Authentication
) -> APIRouter:
    router = APIRouter(responses=ERROR_RESPONSES)
    sets = "/v1/projects/{project_id}/form-sets"

    @router.get(sets, operation_id="listProjectFormSets")
    async def project_sets(
        project_id: UUID, user_id: Annotated[UUID, Depends(authenticate)]
    ) -> list[FormSetSummary]:
        async with user_transaction(sessions, user_id) as session:
            return await form_sets.list_sets(session, project_id)

    @router.get(sets + "/{set_id}", operation_id="getProjectFormSet")
    async def project_set(
        project_id: UUID, set_id: UUID, user_id: Annotated[UUID, Depends(authenticate)]
    ) -> FormSet:
        async with user_transaction(sessions, user_id) as session:
            return await form_sets.get_set(session, project_id, set_id)

    @router.post(sets, operation_id="saveProjectFormSet")
    async def save_project_set(
        project_id: UUID,
        payload: FormSetCreate,
        user_id: Annotated[UUID, Depends(authenticate)],
        if_match: Annotated[str | None, Header()] = None,
    ) -> FormSetSummary:
        async with user_transaction(sessions, user_id) as session:
            return await form_sets.save_set(session, project_id, payload.source_version, if_match)

    @router.get("/v1/form-templates", operation_id="listFormTemplates")
    async def template_list(user_id: Annotated[UUID, Depends(authenticate)]) -> list[FormTemplate]:
        """List the ready-made forms to start from; managers only."""
        async with user_transaction(sessions, user_id) as session:
            return await forms.list_templates(session)

    return router
