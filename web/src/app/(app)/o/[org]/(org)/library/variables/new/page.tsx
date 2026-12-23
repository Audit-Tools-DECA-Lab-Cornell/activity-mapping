import type { Metadata } from "next";

import { OrgLibraryGate } from "@/features/library/gates";
import { NewVariablePage } from "@/features/library/NewVariablePage";

export const metadata: Metadata = { title: "New variable" };

/** A new Organization variable, for owners and admins. */
export default async function OrgNewVariablePage({ params }: { params: Promise<{ org: string }> }) {
	const { org } = await params;
	return (
		<OrgLibraryGate address={org}>
			{orgRef => (
				<NewVariablePage
					place={{ scope: "organization", org }}
					scopeId={orgRef.id}
					abilities={{ projectManager: false, orgManager: true }}
					level="organization"
				/>
			)}
		</OrgLibraryGate>
	);
}
