import "server-only";

import { ButtonLink } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { PageHeader } from "@/components/contour/PageHeader";
import { ScreenState } from "@/components/contour/ScreenState";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { getProject } from "@/lib/api/workspace";
import { settle } from "@/lib/workspace/result";

import { readLibrary, readVariable, readVariableUsage } from "./read";
import { editAccess, libraryHref, type LibraryPlace } from "./variable";
import { VariableScreen } from "./VariableScreen";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_ACCESS = {
	project: "Only project managers and viewers can open the project library.",
	organization: "Only organization owners and admins can open the organization library."
} as const;

/** While the variable's reads are on their way: the page's title and still rows, after the skeleton delay. */
export function VariableLoading({ place }: { place: LibraryPlace }) {
	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				breadcrumbs={[{ label: "Library", href: libraryHref(place) }, { label: "Variable" }]}
				title="Variable"
			/>
			<Island flush divided={false} title="Settings">
				<ScreenState kind="loading" loadingLabel="Loading the variable…" rows={6} headingLevel={3} />
			</Island>
		</div>
	);
}

/** A variable this library does not hold, or holds no longer: said plainly, with the way back. */
function VariableMissing({ place }: { place: LibraryPlace }) {
	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				breadcrumbs={[{ label: "Library", href: libraryHref(place) }, { label: "Variable" }]}
				title="Variable"
			/>
			<Island flush divided={false}>
				<ScreenState
					kind="empty"
					icon="book-open"
					title="This variable is not in the library"
					body={
						place.scope === "project"
							? "It may have been deleted. Forms that used it keep their copy."
							: "It may have been deleted, or it belongs to a project's library. Forms that used it keep their copy."
					}
					actions={
						<ButtonLink variant="outline" icon="arrow-left" href={libraryHref(place)}>
							Back to the library
						</ButtonLink>
					}
				/>
			</Island>
		</div>
	);
}

/**
 * The variable page's reads, made after the page's gate has decided: the variable itself with its ETag, where
 * it is used, and the scope's library, which names the variables its display rule needs. A failed read is
 * shown as one, never as an empty usage list; a variable the library does not hold says so.
 */
export async function VariablePage({
	place,
	scopeId,
	projectId,
	placeName,
	variableId
}: {
	place: LibraryPlace;
	/** The project's id on a project's page, the organization's on its own. */
	scopeId: string;
	projectId: string | null;
	placeName: string;
	variableId: string;
}) {
	const id = variableId.toLowerCase();
	if (!UUID.test(id)) return <VariableMissing place={place} />;
	const [detail, usage, library, project] = await Promise.all([
		settle(readVariable(place.scope, scopeId, id)),
		settle(readVariableUsage(place.scope, scopeId, id)),
		settle(readLibrary(place.scope, scopeId)),
		projectId ? settle(getProject(projectId)) : null
	]);
	const readFailed = !detail.ok ? detail.failure : !usage.ok ? usage.failure : !library.ok ? library.failure : null;
	// The editor gives a date or time the project's time zone: when that read failed, the page says so rather than
	// guess one. Someone who may only read the variable needs no time zone.
	const failed =
		readFailed ??
		(project && !project.ok && detail.ok && usage.ok && editAccess(detail.data, usage.data).kind === "edit"
			? project.failure
			: null);
	const failedWhat = readFailed ? "the variable" : "the project";
	if (failed?.code === "not_found") return <VariableMissing place={place} />;
	if (failed || !detail.ok || !usage.ok || !library.ok)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader
					breadcrumbs={[{ label: "Library", href: libraryHref(place) }, { label: "Variable" }]}
					title="Variable"
				/>
				{failed && <LoadFailure failure={failed} what={failedWhat} noAccess={NO_ACCESS[place.scope]} />}
			</div>
		);
	return (
		<VariableScreen
			place={place}
			projectId={projectId}
			placeName={placeName}
			detail={detail.data}
			usage={usage.data}
			library={library.data}
			// The organization's page has no project; a read-only page never shows the editor that uses it.
			timeZone={project?.ok ? project.data.timezone : "UTC"}
		/>
	);
}
