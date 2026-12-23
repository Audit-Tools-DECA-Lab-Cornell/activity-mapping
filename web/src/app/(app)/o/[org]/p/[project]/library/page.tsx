import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/contour/PageHeader";
import { ProjectLibraryGate } from "@/features/library/gates";
import { LibraryCatalog, LibraryLoading } from "@/features/library/LibraryCatalog";
import { NewVariableLink } from "@/features/library/NewVariableLink";
import { projectHref } from "@/features/shell/navigation";

export const metadata: Metadata = { title: "Library" };

/**
 * A project's library: the variables of all four levels it can use. Project managers and viewers may
 * read it; the gate decides before the one library request is made. "New variable" is for those who may add
 * to it, and carries the level being looked at.
 */
export default async function ProjectLibraryPage({
	params,
	searchParams
}: {
	params: Promise<{ org: string; project: string }>;
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	const [{ org, project }, query] = await Promise.all([params, searchParams]);
	return (
		<ProjectLibraryGate org={org} project={project} title="Library">
			{({ ref, mayChange, mayChangeOrganization }) => (
				<div className="flex flex-col gap-6">
					<PageHeader
						title="Library"
						lead="Variables this project's forms can use: Universal, this organization's, this project's and its sites'."
						actions={
							mayChange ? (
								<NewVariableLink
									href={projectHref(org, project, "library/variables/new")}
									carryLevel
									allowOrganization={mayChangeOrganization}
								/>
							) : undefined
						}
					/>
					<Suspense fallback={<LibraryLoading />}>
						<LibraryCatalog
							scope="project"
							scopeId={ref.id}
							query={query}
							variablesHref={projectHref(org, project, "library/variables")}
							canAdd={mayChange}
						/>
					</Suspense>
				</div>
			)}
		</ProjectLibraryGate>
	);
}
