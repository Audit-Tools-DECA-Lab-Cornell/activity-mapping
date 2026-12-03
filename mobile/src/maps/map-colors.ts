import { z } from "zod";
import { hexWithAlpha, type MapBase, type MapPalette, mapPalettes } from "./palette";

export const mapColorSchema = z.union([
  z.string().regex(/^#[0-9a-fA-F]{6}$/),
  z.number().int().min(0).max(63),
]);
export type MapColor = z.infer<typeof mapColorSchema>;

export function resolveMapColor(color: MapColor | undefined, palette: MapPalette) {
  return typeof color === "number" ? palette.imported[color % palette.imported.length] : color;
}

export function colorProperties(color: MapColor | undefined) {
  return {
    map_color_day: resolveMapColor(color, mapPalettes.day),
    map_color_night: resolveMapColor(color, mapPalettes.night),
  };
}

export function mapColorPaint(
  base: MapBase,
  fallback: string,
  translucent = false,
): ["to-color", ["get", string], string] {
  const theme = base === "night" ? "night" : "day";
  return ["to-color", ["get", `map_color_${theme}${translucent ? "_fill" : ""}`], fallback];
}

export function zoneColorProperties(color: MapColor | undefined) {
  const { map_color_day, map_color_night } = colorProperties(color);
  return {
    map_color_day,
    map_color_night,
    map_color_day_fill:
      map_color_day && hexWithAlpha(map_color_day, mapPalettes.day.zone.fillOpacity),
    map_color_night_fill:
      map_color_night && hexWithAlpha(map_color_night, mapPalettes.night.zone.fillOpacity),
  };
}
