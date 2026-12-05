import "server-only";

import { Island } from "@/components/contour/Island";
import { ScreenState } from "@/components/contour/ScreenState";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { settle } from "@/lib/workspace/result";

import { LibraryScreen } from "./LibraryScreen";
import type { LibraryScope } from "./model";
import { readOrgLibrary, readProjectLibrary } from "./read";

/** The filters a library address may carry; anything else is left out of the view (model.ts). */
const VIEW_KEYS = ["level", "group", "format", "q"] as const;

/** The address's filters, as the screen reads them on its first render. */
function searchOf(query: Readonly<Record<string, string | string[] | undefined>>): string {
	const params = new URLSearchParams();
	for (const key of VIEW_KEYS) {
		const value = query[key];
		const first = Array.isArray(value) ? value[0] : value;
		if (first) params.set(key, first);
	}
	return params.toString();
}

/** While the one library request is on its way: still rows in the island, after the skeleton delay. */
export function LibraryLoading() {
	return (
		<Island flush divided={false} title="Variables">
			<ScreenState kind="loading" loadingLabel="Loading the library…" rows={6} headingLevel={3} />
		</Island>
	);
}

/**
 * The Library page's variables, shared by the project and organization pages: one request for the
 * scope, then every filter in the browser. Render it inside the page's gate, which has already decided
 * that this person may read this scope.
 */
export async function LibraryCatalog({
	scope,
	scopeId,
	query
}: {
	scope: LibraryScope;
	/** The project's id on a project's page, the organization's on its own. */
	scopeId: string;
	query: Readonly<Record<string, string | string[] | undefined>>;
}) {
	const read = await settle(scope === "project" ? readProjectLibrary(scopeId) : readOrgLibrary(scopeId));
	if (!read.ok)
		return (
			<LoadFailure
				failure={read.failure}
				what="the library"
				noAccess={
					scope === "project"
						? "Only project managers and viewers can open the project library."
						: "Only organization owners and admins can open the organization library."
				}
			/>
		);
	const search = searchOf(query);
	// A new address from a link starts a fresh view; the screen's own filter changes keep this one.
	return <LibraryScreen key={search} scope={scope} library={read.data} search={search} />;
}
