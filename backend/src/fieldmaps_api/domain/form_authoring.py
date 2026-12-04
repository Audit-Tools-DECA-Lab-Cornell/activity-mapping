"""Establish explicit question-ID export provenance only for current draft writes."""

from pydantic import JsonValue


def normalized_question(raw: JsonValue, *, infer_legacy_role: bool) -> JsonValue:
    """Leave malformed shapes intact for the production definition validator to reject."""
    if not isinstance(raw, dict):
        return raw
    question_id = raw.get("id")
    if not isinstance(question_id, str) or not isinstance(raw.get("exportColumn"), str):
        return raw
    normalized: dict[str, JsonValue] = {**raw, "exportColumn": question_id}
    if (
        infer_legacy_role
        and "role" not in raw
        and raw.get("kind") == "text"
        and raw.get("exportColumn") == "observer"
        and raw.get("valueSource", "manual") == "manual"
    ):
        normalized["role"] = "observer"
    dynamic = raw.get("dynamicFrom")
    if isinstance(dynamic, dict):
        groups = dynamic.get("sets")
        if isinstance(groups, dict):
            sets: dict[str, JsonValue] = {
                key: {**group, "exportColumn": question_id}
                if isinstance(group, dict) and isinstance(group.get("exportColumn"), str)
                else group
                for key, group in groups.items()
            }
            normalized["dynamicFrom"] = {**dynamic, "sets": sets}
    return normalized


def normalize_draft_columns(definition: dict[str, JsonValue]) -> dict[str, JsonValue]:
    """Copy historical mappings into authored provenance without mutating the source instrument."""
    normalized: dict[str, JsonValue] = {**definition}
    if "columnNaming" not in definition or definition["columnNaming"] == "questionId":
        normalized["columnNaming"] = "questionId"
    questions = definition.get("questions")
    if isinstance(questions, list):
        normalized["questions"] = [
            normalized_question(question, infer_legacy_role="columnNaming" not in definition)
            for question in questions
        ]
    return normalized


def submitted_column_collision(definition: dict[str, JsonValue]) -> str | None:
    """Find a nonempty data column submitted by more than one question."""
    questions = definition.get("questions")
    if not isinstance(questions, list):
        return None
    seen: set[str] = set()
    for question in questions:
        if not isinstance(question, dict):
            continue
        columns = submitted_question_columns(question)
        for column in columns:
            if column in seen:
                return column
        seen.update(columns)
    return None


def submitted_question_columns(question: dict[str, JsonValue]) -> list[str]:
    submitted = [question.get("exportColumn")]
    dynamic = question.get("dynamicFrom")
    sets = dynamic.get("sets") if isinstance(dynamic, dict) else None
    if isinstance(sets, dict):
        submitted.extend(
            group.get("exportColumn") for group in sets.values() if isinstance(group, dict)
        )
    return [column for column in submitted if isinstance(column, str) and column]
