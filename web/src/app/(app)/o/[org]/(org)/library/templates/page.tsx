import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/contour/PageHeader";
import { OrgLibraryGate } from "@/features/library/gates";
import { LibraryTabs } from "@/features/library/LibraryTabs";
import { TemplateCatalog, TemplatesLoading } from "@/features/library/TemplateCatalog";

export const metadata: Metadata = { title: "Form templates" };

/**
 * The organization library's Form templates view (LIBRARY-UI.md 6.1): Universal and Organization templates, for
 * owners and admins, who add and change the organization's own. The gate decides before the one request is made.
 */
export default async function OrgTemplatesPage({ params }: { params: Promise<{ org: string }> }) {
	const { org } = await params;
	return (
		<OrgLibraryGate address={org}>
			{orgRef => (
				<div className="flex flex-col gap-6">
					<PageHeader
						title="Library"
						lead="Form templates every project in this organization can start a form from: Universal and this organization's."
					/>
					<LibraryTabs place={{ scope: "organization", org }} />
					<Suspense fallback={<TemplatesLoading />}>
						<TemplateCatalog place={{ scope: "organization", org }} scopeId={orgRef.id} canAdd />
					</Suspense>
				</div>
			)}
		</OrgLibraryGate>
	);
}
