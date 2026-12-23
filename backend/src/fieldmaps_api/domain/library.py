"""Validate a library question without pretending its references are form question IDs."""

from datetime import UTC, datetime

from pydantic import JsonValue, ValidationError

from fieldmaps_api.domain.form_definition import CanonicalDefinition, Condition, Junction, Question
from fieldmaps_api.domain.form_question_rules import extended_question_problems
from fieldmaps_api.domain.form_references import inverted_bounds
from fieldmaps_api.domain.forms import FormDefinition
from fieldmaps_api.errors import DomainError
from fieldmaps_api.library_schemas import Template, Variable, VariableReplace


def validate_settings(item: VariableReplace, index: int | None = None) -> None:
    settings = item.settings
    raw = settings.model_dump(mode="json", by_alias=True, exclude_unset=True)
    path: list[str | int] = [] if index is None else ["items", index]
    if not item.group.strip():
        raise invalid([*path, "group"])
    path.append("settings")
    if not all(v.strip() for v in (settings.label, settings.source, settings.export_column)):
        raise invalid(path)
    try:
        question = Question.model_validate(
            dict(raw, id=settings.export_column, code="Variable", act=item.section)
        )
    except ValidationError as error:
        raise invalid(path) from error
    form = CanonicalDefinition.model_validate(
        {
            "version": "1",
            "title": "Library",
            "summary": "Library",
            "source": "Library",
            "status": "draft",
            "inclusion": "Library",
            "columnNaming": "questionId",
            "questions": [question],
        }
    )
    if extended_question_problems(question, form) or inverted_bounds(question):
        raise invalid(path)
    if question.options_pending is not None and question.required:
        raise invalid([*path, "optionsPending"])
    if question.kind != "number" and (question.min is not None or question.max is not None):
        raise invalid(path)
    if question.kind != "text" and (question.max_length is not None or question.rows is not None):
        raise invalid(path)


def invalid(path: list[str | int]) -> DomainError:
    return DomainError(
        "library_invalid",
        "Invalid variable settings",
        422,
        {"issues": [{"kind": "invalid_settings", "path": list(path)}]},
    )


def template_invalid(path: list[str | int]) -> DomainError:
    return DomainError(
        "library_invalid",
        "Invalid reference template",
        422,
        {"issues": [{"kind": "invalid_settings", "path": list(path)}]},
    )


def rebind_condition(condition: Condition, columns: dict[str, str]) -> dict[str, JsonValue]:
    raw = condition.model_dump(mode="json", by_alias=True, exclude_unset=True)
    if isinstance(condition, Junction):
        raw["of"] = [rebind_condition(part, columns) for part in condition.of]
    else:
        raw["question"] = columns[condition.question]
    return raw


def expand_template(
    template: Template, variables: list[Variable], name: str, version: str
) -> dict[str, JsonValue]:
    """Build independent schema-3 copies in reference order at one server instant."""
    if [item.id for item in variables] != template.variable_ids:
        raise template_invalid(["variable_ids"])
    columns = {str(item.id): item.settings.export_column for item in variables}
    copied_at = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    questions: list[JsonValue] = []
    try:
        for item in variables:
            settings = item.settings
            raw = settings.model_dump(mode="json", by_alias=True, exclude_unset=True)
            if settings.depends_on:
                raw["dependsOn"] = rebind_condition(settings.depends_on, columns)
            if settings.dynamic_from:
                dynamic = settings.dynamic_from.model_dump(
                    mode="json", by_alias=True, exclude_unset=True
                )
                dynamic["question"] = columns[settings.dynamic_from.question]
                raw["dynamicFrom"] = dynamic
            questions.append(
                {
                    **raw,
                    "id": settings.export_column,
                    "code": item.code,
                    "act": item.section,
                    "librarySource": {
                        "variableId": str(item.id),
                        "level": item.level,
                        "code": item.code,
                        "copiedRevision": item.revision,
                        "copiedAt": copied_at,
                        "edited": False,
                    },
                }
            )
        definition: dict[str, JsonValue] = {
            "version": version,
            "title": name,
            "summary": template.description if template.description.strip() else template.name,
            "status": "draft",
            "source": f"Form template {template.id}",
            "inclusion": "Questions copied from the selected form template",
            "columnNaming": "questionId",
            "questions": questions,
        }
        FormDefinition.model_validate(definition)
    except (KeyError, ValidationError) as error:
        raise template_invalid(["variable_ids"]) from error
    return definition
