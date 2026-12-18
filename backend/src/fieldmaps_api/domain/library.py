"""Validate a library question without pretending its references are form question IDs."""

from pydantic import ValidationError

from fieldmaps_api.domain.form_definition import CanonicalDefinition, Question
from fieldmaps_api.domain.form_question_rules import extended_question_problems
from fieldmaps_api.domain.form_references import inverted_bounds
from fieldmaps_api.errors import DomainError
from fieldmaps_api.library_schemas import VariableReplace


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
