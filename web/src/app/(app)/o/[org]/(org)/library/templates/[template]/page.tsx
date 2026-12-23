import type { Metadata } from "next";
import { Suspense } from "react";

import { OrgLibraryGate } from "@/features/library/gates";
import { TemplateLoading, TemplatePage } from "@/features/library/TemplatePage";

export const metadata: Metadata = { title: "Form template" };

/**
 * One Universal or Organization form template, for owners and admins: the editor for the organization's own
 * (LIBRARY-UI.md 6.2), the read-only page for a Universal one.
 */
export default async function OrgTemplatePage({ params }: { params: Promise<{ org: string; template: string }> }) {
	const { org, template } = await params;
	const place = { scope: "organization", org } as const;
	return (
		<OrgLibraryGate address={org}>
			{orgRef => (
				<Suspense fallback={<TemplateLoading place={place} />}>
					<TemplatePage
						place={place}
						scopeId={orgRef.id}
						placeName={orgRef.name}
						templateId={template}
						orgManager
					/>
				</Suspense>
			)}
		</OrgLibraryGate>
	);
}
