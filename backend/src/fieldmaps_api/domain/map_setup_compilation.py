"""Compile reviewed setup geometry into the unchanged published-package contract."""

from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from pydantic import TypeAdapter, ValidationError

from fieldmaps_api.domain.geojson import Feature, FeatureCollection, Geometry
from fieldmaps_api.domain.map_colors import MapColor
from fieldmaps_api.domain.packages import PreparationCheck, ProjectFile
from fieldmaps_api.errors import ValidationFailedError
from fieldmaps_api.map_setup_schemas import MapSetupReplace, SetupIssue, SetupLayer, SetupRole
from fieldmaps_api.zone_draft_schemas import DraftReplace
from fieldmaps_api.zone_import_schemas import PackageRequest, ZoneIdentityMapping

GEOMETRY: TypeAdapter[Geometry] = TypeAdapter(Geometry)
CHECK_DETAIL_LIMIT = 2000
type ReviewedFeatures = list[tuple[str, Feature, SetupRole, MapColor, UUID | None]]


@dataclass(frozen=True, slots=True)
class CompiledSetup:
    package: PackageRequest
    zone_colors: dict[UUID, MapColor]


def validate_map(
    content: MapSetupReplace,
    layers: Sequence[SetupLayer],
    issues: Sequence[SetupIssue],
) -> ReviewedFeatures:
    if content.outline is None or not content.zones:
        message = "Add a site outline and at least one zone before saving the map."
        raise ValidationFailedError(message)
    validate_zone_names(content)
    source = {
        (layer.source_id, item.feature_key): (
            layer.name,
            item.feature,
            content.layer_colors.get(layer.source_id, layer.color) or index,
        )
        for index, layer in enumerate(layers)
        for item in layer.features
    }
    assigned = {(item.source_id, item.feature_key): item for item in content.assignments}
    if len(assigned) != len(content.assignments) or set(assigned) != set(source):
        message = "Review every imported feature before saving the map."
        raise ValidationFailedError(message)
    omitted = set(content.confirmed_omissions)
    if any(issue.source_id not in omitted for issue in issues):
        message = "Review each layer that could not be imported before saving the map."
        raise ValidationFailedError(message)
    allowed = {
        "ground": {"Polygon", "MultiPolygon"},
        "paths": {"LineString", "MultiLineString", "Polygon", "MultiPolygon"},
        "trees": {"Point", "MultiPoint", "Polygon", "MultiPolygon"},
        "outline": {"Polygon", "MultiPolygon"},
        "zones": {"Polygon", "MultiPolygon"},
    }
    reviewed: ReviewedFeatures = []
    for key, (layer_name, feature, color) in source.items():
        assignment = assigned[key]
        role = assignment.role
        if role == "leave_out":
            continue
        if feature.geometry.type not in allowed[role]:
            message = "Choose a role compatible with the imported feature's geometry."
            raise ValidationFailedError(message)
        reviewed.append((layer_name, feature, role, color, assignment.zone_id))
    return reviewed


def compile_package(  # noqa: PLR0913, PLR0917 - canonical package context and reviewed input
    site: UUID,
    request: UUID,
    expected: UUID | None,
    content: MapSetupReplace,
    layers: list[SetupLayer],
    issues: list[SetupIssue],
    project: ProjectFile | None,
) -> CompiledSetup:
    reviewed = validate_map(content, layers, issues)
    if content.outline is None or content.form_version is None:
        message = "Choose a published observation form before publishing for observers."
        raise ValidationFailedError(message)
    outline_color = next((color for _, _, role, color, _ in reviewed if role == "outline"), None)
    zone_colors = {zone_id: color for _, _, _, color, zone_id in reviewed if zone_id is not None}
    ground = [
        Feature(
            type="Feature",
            geometry=GEOMETRY.validate_python(content.outline.model_dump()),
            properties={"kind": "site", "map_color": outline_color},
        )
    ]
    paths: list[Feature] = []
    trees: list[Feature] = []
    references = {"ground": ground, "paths": paths, "trees": trees}
    for layer_name, feature, role, color, _ in reviewed:
        if role in references:
            references[role].append(
                reference_feature(feature, role, layer_name if project else None, color)
            )
    zone_features = [
        Feature(
            type="Feature",
            geometry=GEOMETRY.validate_python(z.geometry.model_dump()),
            properties={"id": str(z.zone_id), "name": z.zone_label},
        )
        for z in content.zones
    ]
    body = {
        "ground": FeatureCollection(type="FeatureCollection", features=ground).model_dump(
            mode="json"
        ),
        "zones": FeatureCollection(type="FeatureCollection", features=zone_features).model_dump(
            mode="json"
        ),
    }
    if paths:
        body["paths"] = FeatureCollection(type="FeatureCollection", features=paths).model_dump(
            mode="json"
        )
    if trees:
        body["trees"] = FeatureCollection(type="FeatureCollection", features=trees).model_dump(
            mode="json"
        )
    package = PackageRequest.model_validate(
        {
            "site_id": site,
            "request_id": request,
            "expected_current_package_id": expected,
            "form_version": content.form_version,
            "inventory_form_version": content.inventory_form_version,
            "layers": body,
            "project_file": project,
            "leave_out_online_basemaps": sorted(
                {issue.layer for issue in issues if issue.kind == "online_basemap"}
            ),
            "zone_identity_map": [
                ZoneIdentityMapping(
                    source_feature_id=str(z.zone_id), zone_id=z.zone_id, zone_code=z.zone_code
                )
                for z in content.zones
            ],
            "change_note": content.change_note,
        }
    )
    return CompiledSetup(package, zone_colors)


def reference_feature(
    feature: Feature, role: SetupRole, layer_name: str | None, color: MapColor
) -> Feature:
    properties = dict(feature.properties)
    properties["map_color"] = color
    if layer_name is not None:
        properties.setdefault("qgis_layer", layer_name)
    if role == "ground" and (feature.text("kind") or "").casefold() == "site":
        properties["kind"] = "ground"
    return feature.model_copy(update={"properties": properties})


def reviewed_layer_check(
    content: MapSetupReplace, layers: tuple[SetupLayer, ...], issues: tuple[SetupIssue, ...]
) -> PreparationCheck:
    excluded = {
        (item.source_id, item.feature_key)
        for item in content.assignments
        if item.role == "leave_out"
    }
    kept: list[str] = []
    left_out = [issue.layer for issue in issues if issue.kind != "online_basemap"]
    for layer in layers:
        included = sum(
            (layer.source_id, item.feature_key) not in excluded for item in layer.features
        )
        if included:
            kept.append(layer.name)
        if included < len(layer.features):
            left_out.append(layer.name)
    detail = (
        f"Sources with map features included: {', '.join(kept)}."
        if kept
        else "No source features included."
    )
    if left_out:
        detail = f"Sources with features left out: {', '.join(left_out)}. {detail}"
    return PreparationCheck(
        step="layer-sources",
        state="warning" if left_out else "passed",
        detail=(
            detail if len(detail) <= CHECK_DETAIL_LIMIT else detail[: CHECK_DETAIL_LIMIT - 1] + "…"
        ),
    )


def validate_zone_names(content: MapSetupReplace) -> None:
    try:
        DraftReplace.model_validate(
            {"zones": [z.model_dump() for z in content.zones], "change_note": content.change_note}
        )
    except ValidationError as error:
        message = "Give each zone a name and a unique code before publishing."
        raise ValidationFailedError(message) from error
