import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/contour/PageHeader";
import { ProjectLibraryGate } from "@/features/library/gates";
import { LibraryCatalog, LibraryLoading } from "@/features/library/LibraryCatalog";

export const metadata: Metadata = { title: "Library" };

/**
 * A project's library: the variables of all four levels it can use. Project managers and viewers may
 * read it; the gate decides before the one library request is made.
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
			{ref => (
				<div className="flex flex-col gap-6">
					<PageHeader
						title="Library"
						lead="Variables this project's forms can use: Universal, this organization's, this project's and its sites'."
					/>
					<Suspense fallback={<LibraryLoading />}>
						<LibraryCatalog place={{ scope: "project", org, project }} scopeId={ref.id} query={query} />
					</Suspense>
				</div>
			)}
		</ProjectLibraryGate>
	);
}
