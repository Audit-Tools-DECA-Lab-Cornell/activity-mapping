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

/** A variable to open in place, `?variable=<id>`: the link a copied question's source line gives (5.2). */
function openedOf(query: Readonly<Record<string, string | string[] | undefined>>): string | null {
	const value = query.variable;
	const first = Array.isArray(value) ? value[0] : value;
	return first ? first.toLowerCase() : null;
}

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
	query,
	variablesHref,
	canAdd = false
}: {
	scope: LibraryScope;
	/** The project's id on a project's page, the organization's on its own. */
	scopeId: string;
	query: Readonly<Record<string, string | string[] | undefined>>;
	/** Where each variable's own page lives: `…/library/variables`. */
	variablesHref: string;
	/** The page offers this person "New variable" (LIBRARY-UI.md 4.2). */
	canAdd?: boolean;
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
	const wanted = openedOf(query);
	// Only a variable this read lists opens; any other value is left out, as an unknown filter is.
	const opened = read.data.variables.some(entry => entry.variable.id === wanted) ? wanted : null;
	// A new address from a link starts a fresh view; the screen's own filter changes keep this one.
	return (
		<LibraryScreen
			key={`${search}#${opened ?? ""}`}
			scope={scope}
			library={read.data}
			opened={opened}
			variablesHref={variablesHref}
			canAdd={canAdd}
		/>
	);
}
