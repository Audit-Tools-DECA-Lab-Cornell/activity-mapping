"use client";

import { Button } from "@/components/contour/Button";
import { hexColorSchema, resolveMapColor } from "@/lib/map-colors";
import { MAP_PALETTES, useMapPalette } from "@/lib/map-palette";

export function LayerColorField({
	name,
	index,
	imported,
	override,
	disabled,
	onChange
}: {
	readonly name: string;
	readonly index: number;
	readonly imported: string | undefined;
	readonly override: string | undefined;
	readonly disabled: boolean;
	readonly onChange: (color: string | undefined) => void;
}) {
	const [paletteName] = useMapPalette();
	const palette = MAP_PALETTES[paletteName];
	const color = resolveMapColor(override ?? imported ?? index, palette.imported) ?? palette.zone.edge;
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
			<label className="flex items-center gap-2 type-small text-ink-2">
				<input
					className="size-11 cursor-pointer rounded-input border border-line bg-island p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-default"
					type="color"
					aria-label={`Color for ${name}`}
					disabled={disabled}
					value={color}
					onChange={event => onChange(hexColorSchema.parse(event.currentTarget.value))}
				/>
				{override ? "Custom color" : imported ? "QGIS color" : "Automatic color"}
			</label>
			{override && (
				<Button variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(undefined)}>
					{imported ? "Use QGIS color" : "Use automatic color"}
				</Button>
			)}
		</div>
	);
}
