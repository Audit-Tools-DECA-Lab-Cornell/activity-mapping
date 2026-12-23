import type { Metadata } from "next";

import { ProjectLibraryGate } from "@/features/library/gates";
import { NewVariablePage } from "@/features/library/NewVariablePage";
import { resolveOrg } from "@/lib/api/workspace";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";

export const metadata: Metadata = { title: "New variable" };

/**
 * A new Project or Site variable for project managers, or an Organization variable for the organization's owners
 * and admins. `?level=` preselects the level of the Library filter the person came from.
 */
export default async function ProjectNewVariablePage({
	params,
	searchParams
}: {
	params: Promise<{ org: string; project: string }>;
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	const [{ org, project }, query] = await Promise.all([params, searchParams]);
	const level = Array.isArray(query.level) ? query.level[0] : query.level;
	return (
		<ProjectLibraryGate org={org} project={project} needs="change" title="New variable">
			{async ref => {
				const orgRef = await resolveOrg(org);
				return (
					<NewVariablePage
						place={{ scope: "project", org, project }}
						scopeId={ref.id}
						abilities={{
							projectManager: projectAbilities(ref.role).manage,
							orgManager: orgAbilities(orgRef?.role ?? null).manage
						}}
						level={level ?? null}
					/>
				);
			}}
		</ProjectLibraryGate>
	);
}
