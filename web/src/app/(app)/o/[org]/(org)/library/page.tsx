import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/contour/PageHeader";
import { OrgLibraryGate } from "@/features/library/gates";
import { LibraryCatalog, LibraryLoading } from "@/features/library/LibraryCatalog";
import { LibraryTabs } from "@/features/library/LibraryTabs";

export const metadata: Metadata = { title: "Library" };

/**
 * The organization library: Universal and Organization variables. For owners and admins (LIBRARY-UI.md
 * section 3); the gate decides before the one library request is made.
 */
export default async function OrgLibraryPage({
	params,
	searchParams
}: {
	params: Promise<{ org: string }>;
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	const [{ org }, query] = await Promise.all([params, searchParams]);
	return (
		<OrgLibraryGate address={org}>
			{orgRef => (
				<div className="flex flex-col gap-6">
					<PageHeader
						title="Library"
						lead="Variables every project in this organization can use: Universal and this organization's."
					/>
					<LibraryTabs place={{ scope: "organization", org }} />
					<Suspense fallback={<LibraryLoading />}>
						<LibraryCatalog
							place={{ scope: "organization", org }}
							scopeId={orgRef.id}
							query={query}
							canAdd
						/>
					</Suspense>
				</div>
			)}
		</OrgLibraryGate>
	);
}
