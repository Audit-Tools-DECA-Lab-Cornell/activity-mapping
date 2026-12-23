import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/contour/PageHeader";
import { ProjectLibraryGate } from "@/features/library/gates";
import { LibraryTabs } from "@/features/library/LibraryTabs";
import { TemplateCatalog, TemplatesLoading } from "@/features/library/TemplateCatalog";
import { projectAbilities } from "@/lib/workspace/access";

export const metadata: Metadata = { title: "Form templates" };

/**
 * The form templates a new form in this project can start from (LIBRARY-UI.md 6.1). Read-only here: they are
 * changed in the organization library. Project managers start a form from a row; viewers browse.
 */
export default async function ProjectTemplatesPage({ params }: { params: Promise<{ org: string; project: string }> }) {
	const { org, project } = await params;
	return (
		<ProjectLibraryGate org={org} project={project} title="Form templates">
			{ref => (
				<div className="flex flex-col gap-6">
					<PageHeader
						title="Library"
						lead="Form templates a new form in this project can start from: Universal and this organization's."
					/>
					<LibraryTabs place={{ scope: "project", org, project }} />
					<Suspense fallback={<TemplatesLoading />}>
						<TemplateCatalog
							place={{ scope: "project", org, project }}
							scopeId={ref.id}
							canStart={projectAbilities(ref.role).manage}
						/>
					</Suspense>
				</div>
			)}
		</ProjectLibraryGate>
	);
}
