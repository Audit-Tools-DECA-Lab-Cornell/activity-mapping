import type { Metadata } from "next";
import { Suspense } from "react";

import { ProjectLibraryGate } from "@/features/library/gates";
import { TemplateLoading, TemplatePage } from "@/features/library/TemplatePage";
import { resolveOrg } from "@/lib/api/workspace";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";

export const metadata: Metadata = { title: "Form template" };

/**
 * One form template a new form in this project can start from, read-only (LIBRARY-UI.md 6.1): its variables in
 * order and the collector view. Project managers start a form from it; the organization's owners and admins get a
 * link to change it in the organization library.
 */
export default async function ProjectTemplatePage({
	params
}: {
	params: Promise<{ org: string; project: string; template: string }>;
}) {
	const { org, project, template } = await params;
	const place = { scope: "project", org, project } as const;
	return (
		<ProjectLibraryGate org={org} project={project} title="Form template">
			{async ref => (
				<Suspense fallback={<TemplateLoading place={place} />}>
					<TemplatePage
						place={place}
						scopeId={ref.id}
						placeName={ref.name}
						templateId={template}
						canStart={projectAbilities(ref.role).manage}
						orgManager={orgAbilities((await resolveOrg(org))?.role ?? null).manage}
					/>
				</Suspense>
			)}
		</ProjectLibraryGate>
	);
}
