import type { Metadata } from "next";
import { Suspense } from "react";

import { OrgLibraryGate } from "@/features/library/gates";
import { NewTemplatePage, TemplateLoading } from "@/features/library/TemplatePage";

export const metadata: Metadata = { title: "New form template" };

/** A new Organization form template, for owners and admins (LIBRARY-UI.md 6.2). */
export default async function OrgNewTemplatePage({ params }: { params: Promise<{ org: string }> }) {
	const { org } = await params;
	return (
		<OrgLibraryGate address={org}>
			{orgRef => (
				<Suspense
					fallback={<TemplateLoading place={{ scope: "organization", org }} title="New form template" />}>
					<NewTemplatePage org={org} orgId={orgRef.id} placeName={orgRef.name} />
				</Suspense>
			)}
		</OrgLibraryGate>
	);
}
