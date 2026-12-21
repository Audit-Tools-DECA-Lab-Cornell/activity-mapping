import type { ApiError, LibraryBlockers, LibraryCodeConflict, LibraryIssue } from "@/lib/api/errors";

/**
 * The four refusals only library writes send (contract "Typed refusals"), taken from the shared `ApiError`, which
 * reads their details (`libraryIssues`, `libraryBlockers`, `libraryCodeConflict`). Branches on the literal code,
 * never on the server's English. Details that could not be read are null, never an empty list: an empty or
 * missing list of blockers must not be taken to mean that nothing stands in the way. Pure, so the unit tests load
 * it directly.
 */

export type LibraryRefusal =
	/** A template lists the variable or another variable's rule needs it. Null blockers: the details were unreadable. */
	| { readonly code: "library_in_use"; readonly blockers: LibraryBlockers | null }
	/** A change would break what other variables or templates need. */
	| {
			readonly code: "library_dependency_conflict";
			readonly issues: readonly LibraryIssue[];
			readonly blockers: LibraryBlockers | null;
	  }
	| { readonly code: "library_invalid"; readonly issues: readonly LibraryIssue[] }
	/** The code is taken in that library. Null: the details were unreadable. */
	| { readonly code: "library_code_conflict"; readonly taken: LibraryCodeConflict | null };

export type LibraryRefusalCode = LibraryRefusal["code"];

/** The library refusal an `ApiError` carries, or null when it is some other failure. */
export function libraryRefusalOf(error: ApiError): LibraryRefusal | null {
	switch (error.code) {
		case "library_in_use":
			return { code: "library_in_use", blockers: error.libraryBlockers };
		case "library_dependency_conflict":
			return {
				code: "library_dependency_conflict",
				issues: error.libraryIssues,
				blockers: error.libraryBlockers
			};
		case "library_invalid":
			return { code: "library_invalid", issues: error.libraryIssues };
		case "library_code_conflict":
			return { code: "library_code_conflict", taken: error.libraryCodeConflict };
		default:
			return null;
	}
}

/** What a blocker list names, or null when it names nothing readable: then nothing may be inferred from it. */
export function namedBlockers(blockers: LibraryBlockers | null): LibraryBlockers | null {
	if (!blockers) return null;
	return blockers.variables.length > 0 || blockers.templates.length > 0 ? blockers : null;
}
