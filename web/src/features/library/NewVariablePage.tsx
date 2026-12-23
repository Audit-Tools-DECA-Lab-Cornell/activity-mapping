import "server-only";

import { PageHeader } from "@/components/contour/PageHeader";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { getProject } from "@/lib/api/workspace";
import { settle } from "@/lib/workspace/result";

import { levelChoices } from "./authoring";
import { sortedSites } from "./model";
import { NewVariableScreen } from "./NewVariableScreen";
import { readLibrary } from "./read";
import { libraryHref, type LibraryPlace } from "./variable";

/**
 * New variable (LIBRARY-UI.md 4.3), after the page's gate has decided the person may add one here. The scope's
 * library is read once: it gives the sites, the groups to pick from, the codes already taken and the variables a
 * display rule may name. The level is asked first, preselected from the Library filter the person came from.
 */
export async function NewVariablePage({
	place,
	scopeId,
	abilities,
	level
}: {
	place: LibraryPlace;
	scopeId: string;
	abilities: { projectManager: boolean; orgManager: boolean };
	/** The Library page's `?level=` filter, to preselect the level. */
	level: string | null;
}) {
	const [library, project] = await Promise.all([
		settle(readLibrary(place.scope, scopeId)),
		place.scope === "project" ? settle(getProject(scopeId)) : null
	]);
	const header = (
		<PageHeader
			breadcrumbs={[{ label: "Library", href: libraryHref(place) }, { label: "New variable" }]}
			title="New variable"
			lead="A variable every form here can add. Forms copy it when they add it, so changing it later leaves them as they are."
		/>
	);
	if (!library.ok)
		return (
			<div className="flex flex-col gap-6">
				{header}
				<LoadFailure failure={library.failure} what="the library" />
			</div>
		);
	// A date or time a variable asks for takes the project's time zone; a failed read is shown, never guessed.
	if (project && !project.ok)
		return (
			<div className="flex flex-col gap-6">
				{header}
				<LoadFailure failure={project.failure} what="the project" />
			</div>
		);
	const choices = levelChoices(place.scope, abilities, sortedSites(library.data.sites));
	return (
		<div className="flex flex-col gap-6">
			{header}
			<NewVariableScreen
				place={place}
				choices={choices}
				filter={level}
				variables={library.data.variables.map(entry => entry.variable)}
				timeZone={project ? project.data.timezone : "UTC"}
			/>
		</div>
	);
}
