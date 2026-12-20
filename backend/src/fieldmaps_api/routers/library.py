"""Scoped variable library reads and writes."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Path, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from fieldmaps_api.deps import Authentication, user_transaction
from fieldmaps_api.errors import ERROR_RESPONSES, ValidationFailedError
from fieldmaps_api.library_schemas import (
    Library,
    Template,
    TemplateBody,
    TemplateSummary,
    Variable,
    VariableReplace,
    VariablesCreate,
    VariablesCreated,
    VariableUsage,
)
from fieldmaps_api.services import library


def precondition(
    request: Request,
    if_match: Annotated[
        str | None, Header(description="Required strong library entity ETag")
    ] = None,
) -> str | None:
    return ",".join(request.headers.getlist("if-match")) or if_match


def create_router(  # noqa: C901 - one set of routes for both library scopes
    sessions: async_sessionmaker[AsyncSession], authenticate: Authentication
) -> APIRouter:
    async def no_query(request: Request, response: Response) -> None:
        if request.query_params:
            message = "Library routes do not accept query parameters"
            raise ValidationFailedError(message, field="query")
        response.headers["Cache-Control"] = "private, no-store"

    router = APIRouter(responses=ERROR_RESPONSES, dependencies=[Depends(no_query)])

    def scope_router(prefix: str, *, project: bool) -> APIRouter:  # noqa: C901
        child = APIRouter(prefix=prefix)
        kind = "Project" if project else "Org"

        @child.get(
            "/variables",
            operation_id=f"list{kind}LibraryVariables",
            response_model_exclude_unset=True,
        )
        async def variables(
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            user_id: Annotated[UUID, Depends(authenticate)],
        ) -> Library:
            async with user_transaction(sessions, user_id) as session:
                return await library.read(session, scope_id, project=project)

        @child.get(
            "/variables/{variable_id}",
            operation_id=f"get{kind}LibraryVariable",
            response_model_exclude_unset=True,
        )
        async def detail(
            response: Response,
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            variable_id: UUID,
            user_id: Annotated[UUID, Depends(authenticate)],
        ) -> Variable:
            async with user_transaction(sessions, user_id) as session:
                result = await library.detail(session, scope_id, variable_id, project=project)
                response.headers["ETag"] = result.etag
                return result

        @child.get(
            "/variables/{variable_id}/usage",
            operation_id=f"get{kind}LibraryVariableUsage",
            response_model_exclude_unset=True,
        )
        async def usage(
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            variable_id: UUID,
            user_id: Annotated[UUID, Depends(authenticate)],
        ) -> VariableUsage:
            async with user_transaction(sessions, user_id) as session:
                return await library.usage(session, scope_id, variable_id, project=project)

        @child.post(
            "/variables",
            operation_id=f"create{kind}LibraryVariables",
            status_code=201,
            response_model_exclude_unset=True,
        )
        async def create(
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            payload: VariablesCreate,
            user_id: Annotated[UUID, Depends(authenticate)],
        ) -> VariablesCreated:
            """Create one variable or a same-library pair atomically, returning request order."""
            async with user_transaction(sessions, user_id) as session:
                return await library.create_variables(session, scope_id, payload, project=project)

        @child.put(
            "/variables/{variable_id}",
            operation_id=f"replace{kind}LibraryVariable",
            response_model_exclude_unset=True,
        )
        async def replace(  # noqa: PLR0913 - FastAPI binds the entity, scope, body, headers and caller
            *,
            response: Response,
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            variable_id: UUID,
            payload: VariableReplace,
            user_id: Annotated[UUID, Depends(authenticate)],
            tag: Annotated[str | None, Depends(precondition)],
        ) -> Variable:
            """Replace the entire variable settings, section and group at the loaded revision."""
            async with user_transaction(sessions, user_id) as session:
                result = await library.replace_variable(
                    session, scope_id, variable_id, payload, tag, project=project
                )
                response.headers["ETag"] = result.etag
                return result

        @child.delete(
            "/variables/{variable_id}",
            operation_id=f"delete{kind}LibraryVariable",
            status_code=204,
            response_class=Response,
        )
        async def delete_variable(
            request: Request,
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            variable_id: UUID,
            user_id: Annotated[UUID, Depends(authenticate)],
            tag: Annotated[str | None, Depends(precondition)],
        ) -> None:
            """Remove an unused local variable. Saved form copies remain intact."""
            async for chunk in request.stream():
                if chunk:
                    msg = "Delete does not accept a body"
                    raise ValidationFailedError(msg, field="body")
            async with user_transaction(sessions, user_id) as session:
                await library.delete_variable(session, scope_id, variable_id, tag, project=project)

        @child.get("/templates", operation_id=f"list{kind}LibraryTemplates")
        async def templates(
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            user_id: Annotated[UUID, Depends(authenticate)],
        ) -> list[TemplateSummary]:
            async with user_transaction(sessions, user_id) as session:
                return await library.list_templates(session, scope_id, project=project)

        @child.get("/templates/{template_id}", operation_id=f"get{kind}LibraryTemplate")
        async def template(
            response: Response,
            scope_id: Annotated[UUID, Path(alias="project_id" if project else "org_id")],
            template_id: UUID,
            user_id: Annotated[UUID, Depends(authenticate)],
        ) -> Template:
            async with user_transaction(sessions, user_id) as session:
                result = await library.template_detail(
                    session, scope_id, template_id, project=project
                )
                response.headers["ETag"] = result.etag
                return result

        return child

    router.include_router(scope_router("/v1/projects/{project_id}/library", project=True))
    router.include_router(scope_router("/v1/orgs/{org_id}/library", project=False))
    router.include_router(template_write_router(sessions, authenticate))
    return router


def template_write_router(
    sessions: async_sessionmaker[AsyncSession], authenticate: Authentication
) -> APIRouter:
    router = APIRouter()
    template_path = "/v1/orgs/{org_id}/library/templates"

    @router.post(template_path, operation_id="createOrgLibraryTemplate", status_code=201)
    async def create_template(
        response: Response,
        org_id: UUID,
        payload: TemplateBody,
        user_id: Annotated[UUID, Depends(authenticate)],
    ) -> Template:
        async with user_transaction(sessions, user_id) as session:
            result = await library.create_template(session, org_id, payload)
            response.headers["ETag"] = result.etag
            return result

    @router.put(template_path + "/{template_id}", operation_id="replaceOrgLibraryTemplate")
    async def replace_template(  # noqa: PLR0913 - entity, body, caller and precondition
        *,
        response: Response,
        org_id: UUID,
        template_id: UUID,
        payload: TemplateBody,
        user_id: Annotated[UUID, Depends(authenticate)],
        tag: Annotated[str | None, Depends(precondition)],
    ) -> Template:
        async with user_transaction(sessions, user_id) as session:
            result = await library.replace_template(session, org_id, template_id, payload, tag)
            response.headers["ETag"] = result.etag
            return result

    @router.delete(
        template_path + "/{template_id}",
        operation_id="deleteOrgLibraryTemplate",
        status_code=204,
        response_class=Response,
    )
    async def delete_template(
        request: Request,
        org_id: UUID,
        template_id: UUID,
        user_id: Annotated[UUID, Depends(authenticate)],
        tag: Annotated[str | None, Depends(precondition)],
    ) -> None:
        async for chunk in request.stream():
            if chunk:
                msg = "Delete does not accept a body"
                raise ValidationFailedError(msg, field="body")
        async with user_transaction(sessions, user_id) as session:
            await library.delete_template(session, org_id, template_id, tag)

    return router
