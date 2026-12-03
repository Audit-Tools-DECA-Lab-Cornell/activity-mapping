import { z } from "zod";

export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const mapColorSchema = z.union([hexColorSchema, z.number().int().min(0).max(63)]);
export type MapColor = z.infer<typeof mapColorSchema>;

export function mapColorOf(value: unknown): MapColor | undefined {
	const result = mapColorSchema.safeParse(value);
	return result.success ? result.data : undefined;
}

export function resolveMapColor(color: MapColor | undefined, palette: readonly string[]): string | undefined {
	return typeof color === "number" ? palette[color % palette.length] : color;
}
