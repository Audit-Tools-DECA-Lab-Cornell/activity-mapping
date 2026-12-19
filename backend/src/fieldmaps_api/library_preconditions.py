"""Strong entity preconditions for library writes."""

import re
from uuid import UUID

from fieldmaps_api.domain.form_definition import MAX_SAFE_INTEGER
from fieldmaps_api.errors import DomainError

VARIABLE_TAG = re.compile(
    r'"library-variable:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([1-9][0-9]*)"'
)


def require_variable_etag(value: str | None) -> tuple[UUID, int]:
    match = VARIABLE_TAG.fullmatch(value or "")
    if not match:
        msg = "precondition_required"
        raise DomainError(msg, "A strong library variable If-Match is required", 428)
    if len(match[2]) > len(str(MAX_SAFE_INTEGER)) or int(match[2]) > MAX_SAFE_INTEGER:
        msg = "revision_conflict"
        raise DomainError(msg, "The variable revision is out of range", 412)
    return UUID(match[1]), int(match[2])
