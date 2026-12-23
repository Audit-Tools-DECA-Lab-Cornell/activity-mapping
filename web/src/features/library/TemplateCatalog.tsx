import "server-only";

import { Island } from "@/components/contour/Island";
import { ScreenState } from "@/components/contour/ScreenState";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { settle } from "@/lib/workspace/result";

import { readTemplates } from "./read";
import { TemplatesScreen } from "./TemplatesScreen";
import type { LibraryPlace } from "./variable";

/** While the templates are on their way: still rows in the island, after the skeleton delay. */
export function TemplatesLoading() {
	return (
		<Island flush divided={false} title="Form templates">
			<ScreenState kind="loading" loadingLabel="Loading the form templates…" rows={4} headingLevel={3} />
		</Island>
	);
}

/**
 * The Form templates view's one read, made inside the page's gate: every template the scope can see. A failed
 * read is a failure with Try again, never "No form templates yet".
 */
export async function TemplateCatalog({
	place,
	scopeId,
	canAdd = false,
	canStart = false
}: {
	place: LibraryPlace;
	/** The project's id on a project's page, the organization's on its own. */
	scopeId: string;
	canAdd?: boolean;
	canStart?: boolean;
}) {
	const read = await settle(readTemplates(place.scope, scopeId));
	if (!read.ok)
		return (
			<LoadFailure
				failure={read.failure}
				what="the form templates"
				noAccess={
					place.scope === "project"
						? "Only project managers and viewers can open the project library."
						: "Only organization owners and admins can open the organization library."
				}
			/>
		);
	return <TemplatesScreen place={place} templates={read.data} canAdd={canAdd} canStart={canStart} />;
}
