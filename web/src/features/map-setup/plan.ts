import type { MapColor } from "../../lib/map-colors";
import type { PlanFrame, ProjectedSite } from "../../lib/plan";
import { type CollectionLayers, layersPlan } from "../../lib/sites/archive";
import type { Content, SourceLayer } from "./schema";

export function setupPlan(
	name: string,
	layers: readonly SourceLayer[],
	content: Content,
	frame?: PlanFrame
): ProjectedSite | null {
	const assignments = new Map(content.assignments.map(item => [`${item.source_id}\u0000${item.feature_key}`, item]));
	const zoneColors = new Map<string, MapColor>();
	let outlineColor: MapColor | undefined;
	const references = layers.flatMap((layer, index) => {
		const color = content.layer_colors?.[layer.source_id] ?? layer.color ?? index;
		return layer.features.flatMap(item => {
			const assignment = assignments.get(`${layer.source_id}\u0000${item.feature_key}`);
			const role = assignment?.role;
			if (role === "leave_out") return [];
			if (role === "outline") {
				outlineColor = color;
				return [];
			}
			if (role === "zones" && assignment?.zone_id) {
				zoneColors.set(assignment.zone_id, color);
				return [];
			}
			const kind = item.feature.properties?.kind;
			const feature = {
				...item.feature,
				properties: {
					...item.feature.properties,
					kind: typeof kind === "string" && kind.trim().toLowerCase() === "site" ? "ground" : kind,
					map_color: color
				}
			};
			return [{ feature, role }];
		});
	});
	const polygons = references
		.filter(
			({ feature, role }) =>
				role !== "paths" &&
				role !== "trees" &&
				(feature.geometry?.type === "Polygon" || feature.geometry?.type === "MultiPolygon")
		)
		.map(item => item.feature);
	const lines = references
		.filter(
			({ feature, role }) =>
				role === "paths" ||
				(!role && (feature.geometry?.type === "LineString" || feature.geometry?.type === "MultiLineString"))
		)
		.map(item => item.feature);
	const trees = references
		.filter(
			({ feature, role }) =>
				role === "trees" ||
				(!role && (feature.geometry?.type === "Point" || feature.geometry?.type === "MultiPoint"))
		)
		.map(item => item.feature);
	const data: CollectionLayers = {
		ground: {
			features: [
				...polygons,
				...(content.outline
					? [{ geometry: content.outline, properties: { kind: "site", map_color: outlineColor } }]
					: [])
			]
		},
		paths: { features: lines },
		trees: { features: trees },
		zones: {
			features: content.zones.map(zone => ({
				geometry: zone.geometry,
				// An unnamed zone shows its code; its identity is never a label.
				properties: {
					id: zone.zone_id,
					label: zone.zone_label || zone.zone_code,
					map_color: zoneColors.get(zone.zone_id)
				}
			}))
		}
	};
	// Viewing room is not a site outline: no geometry is invented or saved here.
	return layersPlan(name, data, 60, frame);
}
