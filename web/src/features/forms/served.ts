import { PRODUCT_NAME } from "@/lib/brand";
import { isUnknownSchemaVersion, parseHistoricalDefinition, parseServedDefinition } from "@/lib/forms";

import type { RawDefinition } from "./raw";

/** A served form version, as far as these helpers need it. */
type Served = { readonly schema_version: unknown; readonly definition: unknown };

/**
 * A served form version read through `parseServedDefinition`. When it reads, its definition as authored, for
 * the editor; otherwise the heading a screen shows in place of the editor or the reader. A schema version
 * this build does not read asks for an update; a definition that does not read in the current format needs
 * a project manager.
 */
export function readServed(
	version: Served
):
	| { readonly definition: RawDefinition; readonly problem: null }
	| { readonly definition: null; readonly problem: string } {
	try {
		parseServedDefinition(version.schema_version, version.definition);
		// The parse accepted it, so the stored shape is the authored shape the editor works on.
		return { definition: version.definition as RawDefinition, problem: null };
	} catch (error) {
		return {
			definition: null,
			problem: isUnknownSchemaVersion(error)
				? `Update ${PRODUCT_NAME} to use this form`
				: "This form needs attention"
		};
	}
}

/**
 * The definition of a frozen version that another is compared with, read as the API reads a stored form:
 * an authoring rule added since it was published does not hide it. Null when it does not read.
 */
export function historicalDefinition(version: Served): RawDefinition | null {
	try {
		parseHistoricalDefinition(version.schema_version, version.definition);
		return version.definition as RawDefinition;
	} catch {
		return null;
	}
}
