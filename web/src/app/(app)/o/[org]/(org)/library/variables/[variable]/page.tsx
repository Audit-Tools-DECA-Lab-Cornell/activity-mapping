import type { Metadata } from "next";
import { Suspense } from "react";

import { OrgLibraryGate } from "@/features/library/gates";
import { VariableLoading, VariablePage } from "@/features/library/VariablePage";

export const metadata: Metadata = { title: "Variable" };

/** One Universal or Organization variable, for owners and admins: settings, preview and usage (4.3). */
export default async function OrgVariablePage({ params }: { params: Promise<{ org: string; variable: string }> }) {
	const { org, variable } = await params;
	const place = { scope: "organization", org } as const;
	return (
		<OrgLibraryGate address={org}>
			{orgRef => (
				<Suspense fallback={<VariableLoading place={place} />}>
					<VariablePage
						place={place}
						scopeId={orgRef.id}
						projectId={null}
						placeName={orgRef.name}
						variableId={variable}
					/>
				</Suspense>
			)}
		</OrgLibraryGate>
	);
}
