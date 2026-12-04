"""Canonical input models; aliases preserve the mobile JSON contract."""

from __future__ import annotations

import math
import re
from datetime import datetime
from typing import Annotated, ClassVar, Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, JsonValue, field_validator, model_validator
from pydantic.alias_generators import to_camel

from fieldmaps_api.domain.form_temporal import valid_time_zone

FORM_SCHEMA_VERSION: Final = 3
MAX_SAFE_INTEGER: Final = 9_007_199_254_740_991


def finite_json_number(value: float) -> bool:
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


NonEmpty = Annotated[str, Field(min_length=1)]


class ContractModel(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        frozen=True, extra="ignore", strict=True, alias_generator=to_camel
    )


class Answered(ContractModel):
    kind: Literal["answered"]
    question: NonEmpty


class Comparison(ContractModel):
    kind: Literal["equals", "notEquals", "includes"]
    question: NonEmpty
    option: NonEmpty


class Junction(ContractModel):
    kind: Literal["all", "any"]
    of: Annotated[list[Condition], Field(min_length=1)]


type Condition = Answered | Comparison | Junction


class Option(ContractModel):
    code: NonEmpty
    label: NonEmpty


class OptionSet(ContractModel):
    code: NonEmpty
    export_column: str
    label: NonEmpty
    options: Annotated[list[Option], Field(min_length=1)]


class DynamicFrom(ContractModel):
    question: NonEmpty
    sets: dict[str, OptionSet]


class DateTimeConfig(ContractModel):
    mode: Literal["date", "time", "dateTime"]
    date_format: Literal["iso", "monthFirst", "dayFirst"] = "iso"
    time_format: Literal["12h", "24h"] = "24h"
    time_zone: NonEmpty

    @field_validator("time_zone")
    @classmethod
    def iana_time_zone(cls, value: str) -> str:
        if not valid_time_zone(value):
            message = "timeZone must name a valid IANA time zone"
            raise ValueError(message)
        return value


class LibrarySource(ContractModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(extra="forbid", regex_engine="python-re")

    variable_id: Annotated[
        str,
        Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])"),
    ]
    level: Literal["universal", "organization", "project", "site"]
    code: Annotated[str, Field(pattern=r"^[A-Za-z][A-Za-z0-9_-]{0,99}(?![\s\S])")]
    copied_revision: Annotated[int, Field(ge=1, le=MAX_SAFE_INTEGER)]
    copied_at: str
    edited: bool

    @field_validator("copied_revision", mode="before")
    @classmethod
    def integer_json_number(cls, value: JsonValue) -> JsonValue:
        if isinstance(value, float) and value.is_integer():
            return int(value)
        return value

    @field_validator("copied_at")
    @classmethod
    def utc_timestamp(cls, value: str) -> str:
        if not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?Z",
            value,
        ):
            message = "copiedAt must be a UTC timestamp with at most six fractional digits"
            raise ValueError(message)
        datetime.fromisoformat(value)
        return value


class Question(ContractModel):
    id: NonEmpty
    code: NonEmpty
    export_column: str
    act: Literal["Child", "Social", "Play", "Setting", "Climate", "Inventory", "Record"]
    label: NonEmpty
    hint: NonEmpty | None = None
    kind: Literal["one", "many", "text", "number", "dateTime"]
    role: Literal["observer"] | None = None
    number_mode: Literal["integer", "decimal"] | None = None
    value_source: Literal["manual", "accountId", "observerCode", "captureTime"] | None = None
    date_time: DateTimeConfig | None = None
    options: list[Option] = Field(default_factory=list[Option])
    columns: Annotated[int, Field(ge=1, le=4)] = 1
    required: bool = False
    depends_on: Condition | None = None
    opened_by: NonEmpty | None = None
    dynamic_from: DynamicFrom | None = None
    placeholder: NonEmpty | None = None
    rows: Annotated[int, Field(ge=1, le=8)] | None = None
    max_length: Annotated[int, Field(ge=1, le=9007199254740991)] | None = None
    min: Annotated[int | float, Field(allow_inf_nan=False)] | None = None
    max: Annotated[int | float, Field(allow_inf_nan=False)] | None = None
    source: NonEmpty
    library_source: LibrarySource | None = None
    protocol_flag: NonEmpty | None = None
    options_pending: NonEmpty | None = None

    @field_validator("columns", "rows", "max_length", "min", "max", mode="before")
    @classmethod
    def integer_json_numbers(cls, value: JsonValue) -> JsonValue:
        # JSON has one number type: 1.0 must parse like 1, without coercing strings/bools.
        if isinstance(value, float) and value.is_integer():
            return int(value)
        return value

    @field_validator("min", "max")
    @classmethod
    def finite_bounds(cls, value: float | None) -> int | float | None:
        if value is not None and not finite_json_number(value):
            message = "Numeric bounds must be finite JSON numbers"
            raise ValueError(message)
        return value

    @model_validator(mode="after")
    def reject_explicit_null(self) -> Self:
        for name in self.model_fields_set:
            if getattr(self, name) is None:
                message = f"{name} must be omitted rather than null"
                raise ValueError(message)
        return self


class ProtocolNote(ContractModel):
    id: NonEmpty
    title: NonEmpty
    detail: NonEmpty
    source: NonEmpty


class CanonicalDefinition(ContractModel):
    version: NonEmpty
    title: NonEmpty
    summary: NonEmpty
    source: NonEmpty
    status: Literal["draft", "published"]
    inclusion: NonEmpty
    column_naming: Literal["questionId"] | None = None
    known_export_collisions: list[str] = Field(default_factory=list[str])
    protocol_notes: list[ProtocolNote] = Field(default_factory=list[ProtocolNote])
    questions: Annotated[list[Question], Field(min_length=1)]

    @model_validator(mode="after")
    def marker_not_null(self) -> Self:
        if "column_naming" in self.model_fields_set and self.column_naming is None:
            message = "columnNaming must be omitted rather than null"
            raise ValueError(message)
        return self
