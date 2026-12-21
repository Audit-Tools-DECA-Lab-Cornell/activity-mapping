import type { Metadata } from "next";
import { Suspense } from "react";

import { ProjectLibraryGate } from "@/features/library/gates";
import { VariableLoading, VariablePage } from "@/features/library/VariablePage";

export const metadata: Metadata = { title: "Variable" };

/**
 * One variable this project can use, of any level: settings, preview and usage (4.3). Read-only for anyone who
 * may not change its level; project managers and viewers may open it.
 */
export default async function ProjectVariablePage({
	params
}: {
	params: Promise<{ org: string; project: string; variable: string }>;
}) {
	const { org, project, variable } = await params;
	const place = { scope: "project", org, project } as const;
	return (
		<ProjectLibraryGate org={org} project={project} title="Variable">
			{ref => (
				<Suspense fallback={<VariableLoading place={place} />}>
					<VariablePage
						place={place}
						scopeId={ref.id}
						projectId={ref.id}
						placeName={ref.name}
						variableId={variable}
					/>
				</Suspense>
			)}
		</ProjectLibraryGate>
	);
}
