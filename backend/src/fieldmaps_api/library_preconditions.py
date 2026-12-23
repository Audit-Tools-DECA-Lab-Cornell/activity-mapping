"""Strong entity preconditions for library writes."""

import re
from uuid import UUID

from fieldmaps_api.domain.form_definition import MAX_SAFE_INTEGER
from fieldmaps_api.errors import DomainError

ENTITY_TAG = re.compile(
    r'"library-(variable|template):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([1-9][0-9]*)"'
)


def require_variable_etag(value: str | None) -> tuple[UUID, int]:
    return require_entity_etag(value, "variable")


def require_template_etag(value: str | None) -> tuple[UUID, int]:
    return require_entity_etag(value, "template")


def require_entity_etag(value: str | None, kind: str) -> tuple[UUID, int]:
    match = ENTITY_TAG.fullmatch(value or "")
    if not match or match[1] != kind:
        msg = "precondition_required"
        raise DomainError(msg, f"A strong library {kind} If-Match is required", 428)
    if len(match[3]) > len(str(MAX_SAFE_INTEGER)) or int(match[3]) > MAX_SAFE_INTEGER:
        msg = "revision_conflict"
        raise DomainError(msg, f"The {kind} revision is out of range", 412)
    return UUID(match[2]), int(match[3])
