/** Keep the deployed API address; use its rename alias only when the original key is absent or blank. */
export function resolveApiBaseUrl(primary: string | undefined, alias: string | undefined): string | null {
	return primary?.trim() || alias?.trim() || null;
}
