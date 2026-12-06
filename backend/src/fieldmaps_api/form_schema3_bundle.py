"""Offline validation and SQL preparation for the schema 2 to 3 cutover."""

import sys
from collections.abc import Iterator
from hashlib import sha256
from pathlib import Path
from typing import ClassVar, Final, Literal

from pydantic import BaseModel, ConfigDict, JsonValue, TypeAdapter, ValidationError

from fieldmaps_api.domain.forms import StoredCanonicalDefinition
from fieldmaps_api.form_schema_upgrade import migration_body, sql_literal

VERSION: Final = "20261204015429"
NAME: Final = "form_schema3"
MIGRATION: Final = (
    Path(__file__).resolve().parents[3] / "supabase/migrations" / f"{VERSION}_{NAME}.sql"
)
SOURCE_SCHEMA_VERSION: Final = 2
FORMAT: Final = "decamark-schema3-preflight-1"
USAGE: Final = (
    "Usage: pnpm --silent db:forms:prepare-schema3 < snapshot.json > apply.sql\n"
    "Reads an authorized schema 2 snapshot from stdin and writes SQL for review.\n"
    "See database/hosted/form-schema3-rollout.md. This command never connects.\n"
)


class SnapshotRow(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(strict=True, extra="forbid", frozen=True)
    kind: Literal["form", "template"]
    id: str
    schema_version: int
    definition_text: str


class ValidatedRow(BaseModel):
    kind: Literal["form", "template"]
    id: str
    definition_sha256: str


class PreflightReport(BaseModel):
    format: str = FORMAT
    source_schema_version: Literal[2] = SOURCE_SCHEMA_VERSION
    rows: list[ValidatedRow]


def reserved_paths(value: JsonValue, path: str = "") -> Iterator[str]:
    """Report JSON Pointer paths, even inside properties ignored by schema 2."""
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = path + "/" + key.replace("~", "~0").replace("/", "~1")
            if key == "librarySource":
                yield child_path
            yield from reserved_paths(child, child_path)
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from reserved_paths(child, f"{path}/{index}")


def preflight(snapshot: bytes) -> PreflightReport:
    rows = TypeAdapter(list[SnapshotRow]).validate_json(snapshot)
    if len({(row.kind, row.id) for row in rows}) != len(rows):
        message = "Snapshot contains duplicate form IDs or template codes"
        raise ValueError(message)

    parsed: list[tuple[SnapshotRow, JsonValue]] = []
    problems: list[str] = []
    for row in rows:
        identity = f"{row.kind} {row.id}"
        if row.schema_version != SOURCE_SCHEMA_VERSION:
            problems.append(f"{identity}: requires schema version 2, found {row.schema_version}")
        try:
            definition = TypeAdapter[JsonValue](JsonValue).validate_json(row.definition_text)
        except ValidationError:
            problems.append(f"{identity}: definition is not valid JSON")
            continue
        problems.extend(
            f"{identity}: reserved librarySource key at {path}"
            for path in reserved_paths(definition)
        )
        parsed.append((row, definition))
    if problems:
        raise ValueError("\n".join(problems))

    validated: list[ValidatedRow] = []
    for row, definition in parsed:
        try:
            StoredCanonicalDefinition.model_validate(definition)
        except ValidationError as error:
            for issue in error.errors(include_input=False, include_url=False):
                location = ".".join(map(str, issue["loc"])) or "<definition>"
                problems.append(f"{row.kind} {row.id}: invalid canonical definition at {location}")
            continue
        validated.append(
            ValidatedRow(
                kind=row.kind,
                id=row.id,
                definition_sha256=sha256(row.definition_text.encode()).hexdigest(),
            )
        )
    if problems:
        raise ValueError("\n".join(problems))
    return PreflightReport(rows=sorted(validated, key=lambda row: (row.kind, row.id)))


def application_sql(report: PreflightReport, source: str) -> str:
    return (
        f"-- Migration version: {VERSION}\n"
        f"-- Migration SHA256: {sha256(source.encode()).hexdigest()}\n"
        "BEGIN;\n"
        "SET LOCAL lock_timeout='5s';\n"
        "SET LOCAL statement_timeout='2min';\n"
        "SET LOCAL row_security=off;\n"
        "SET LOCAL standard_conforming_strings=on;\n"
        "SELECT set_config('fieldmaps.schema3_preflight',"
        + sql_literal(report.model_dump_json())
        + ",true);\n"
        + migration_body(source)
        + "\nINSERT INTO supabase_migrations.schema_migrations(version,name,statements)\n"
        + f"VALUES ('{VERSION}','{NAME}',ARRAY[{sql_literal(source)}]);\n"
        + "COMMIT;\n"
    )


def main() -> None:
    if sys.argv[1:] in (["--help"], ["-h"]):
        sys.stdout.write(USAGE)
        return
    if sys.argv[1:]:
        sys.stderr.write(USAGE)
        raise SystemExit(2)
    try:
        report = preflight(sys.stdin.buffer.read())
        sql = application_sql(report, MIGRATION.read_text())
    except ValidationError:
        sys.stderr.write("Invalid schema 3 snapshot structure. No SQL was emitted.\n")
        raise SystemExit(2) from None
    except ValueError as error:
        sys.stderr.write(f"Schema 3 preflight refused. No SQL was emitted.\n{error}\n")
        raise SystemExit(2) from None
    sys.stdout.write(sql)


if __name__ == "__main__":
    main()
