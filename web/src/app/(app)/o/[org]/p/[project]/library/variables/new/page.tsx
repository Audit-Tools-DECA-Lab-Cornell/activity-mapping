import type { Metadata } from "next";

import { PageHeader } from "@/components/contour/PageHeader";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { type ProjectLibraryAccess, ProjectLibraryGate } from "@/features/library/gates";
import { destinationsFor, parseDestination } from "@/features/library/levels";
import { readProjectLibrary } from "@/features/library/read";
import { VariableScreen } from "@/features/library/VariableScreen";
import { projectHref } from "@/features/shell/navigation";
import { getMe, getProject } from "@/lib/api/workspace";
import { DEFAULT_TIME_ZONE } from "@/lib/time";
import { settle } from "@/lib/workspace/result";

export const metadata: Metadata = { title: "New variable" };

type Query = Record<string, string | string[] | undefined>;

/**
 * A new Project or Site variable: project managers, and the organization's owners and admins, who may also add
 * Organization variables from here (LIBRARY-UI.md 4.3). It asks for the level first, preselected from the
 * Library page's level filter (`?level=`).
 */
export default async function ProjectNewVariablePage({
	params,
	searchParams
}: {
	params: Promise<{ org: string; project: string }>;
	searchParams: Promise<Query>;
}) {
	const [{ org, project }, query] = await Promise.all([params, searchParams]);
	return (
		<ProjectLibraryGate org={org} project={project} needs="change" title="New variable">
			{access => <ProjectNewVariable org={org} project={project} level={query.level} access={access} />}
		</ProjectLibraryGate>
	);
}

async function ProjectNewVariable({
	org,
	project,
	level,
	access
}: {
	org: string;
	project: string;
	level: Query[string];
	access: ProjectLibraryAccess;
}) {
	const { ref, mayChangeOrganization } = access;
	const libraryHref = projectHref(org, project, "library");
	const breadcrumbs = [{ label: "Library", href: libraryHref }, { label: "New variable" }];
	const [library, info, me] = await Promise.all([
		settle(readProjectLibrary(ref.id)),
		settle(getProject(ref.id)),
		settle(getMe())
	]);
	if (!library.ok)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader title="New variable" breadcrumbs={breadcrumbs} />
				<LoadFailure failure={library.failure} what="the library" />
			</div>
		);
	const { sites } = library.data;
	return (
		<div className="flex flex-col gap-6">
			<PageHeader title="New variable" breadcrumbs={breadcrumbs} />
			<VariableScreen
				mode="create"
				scope={{ kind: "project", org, project }}
				library={library.data}
				projectId={ref.id}
				libraryHref={libraryHref}
				variablesHref={projectHref(org, project, "library/variables")}
				placeName={ref.name}
				timeZone={info.ok ? info.data.timezone : DEFAULT_TIME_ZONE}
				captureInstant={new Date().toISOString()}
				observer={
					me.ok
						? { userId: me.data.profile.user_id, code: me.data.profile.observer_initials ?? "" }
						: undefined
				}
				destinations={destinationsFor({
					scope: "project",
					sites,
					canManageOrganization: mayChangeOrganization
				})}
				initialDestination={parseDestination(level, sites, { organization: mayChangeOrganization })}
			/>
		</div>
	);
}
