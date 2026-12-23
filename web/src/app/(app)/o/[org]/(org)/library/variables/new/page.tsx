import type { Metadata } from "next";

import { PageHeader } from "@/components/contour/PageHeader";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { OrgLibraryGate } from "@/features/library/gates";
import { destinationsFor } from "@/features/library/levels";
import { readOrgLibrary } from "@/features/library/read";
import { VariableScreen } from "@/features/library/VariableScreen";
import { orgHref } from "@/features/shell/navigation";
import { getMe } from "@/lib/api/workspace";
import { settle } from "@/lib/workspace/result";
import type { OrgRef } from "@/lib/workspace/types";

export const metadata: Metadata = { title: "New variable" };

/** A new Organization variable, for owners and admins. The organization's library holds no other level. */
export default async function OrgNewVariablePage({ params }: { params: Promise<{ org: string }> }) {
	const { org } = await params;
	return <OrgLibraryGate address={org}>{orgRef => <OrgNewVariable org={org} orgRef={orgRef} />}</OrgLibraryGate>;
}

async function OrgNewVariable({ org, orgRef }: { org: string; orgRef: OrgRef }) {
	const libraryHref = orgHref(org, "library");
	const breadcrumbs = [{ label: "Library", href: libraryHref }, { label: "New variable" }];
	const [library, me] = await Promise.all([settle(readOrgLibrary(orgRef.id)), settle(getMe())]);
	if (!library.ok)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader title="New variable" breadcrumbs={breadcrumbs} />
				<LoadFailure failure={library.failure} what="the library" />
			</div>
		);
	return (
		<div className="flex flex-col gap-6">
			<PageHeader title="New variable" breadcrumbs={breadcrumbs} />
			<VariableScreen
				mode="create"
				scope={{ kind: "organization", org }}
				library={library.data}
				projectId={null}
				libraryHref={libraryHref}
				variablesHref={orgHref(org, "library/variables")}
				placeName={orgRef.name}
				// An organization has no time zone of its own; a new date answer starts in UTC, as in the form editor.
				timeZone="UTC"
				captureInstant={new Date().toISOString()}
				observer={
					me.ok
						? { userId: me.data.profile.user_id, code: me.data.profile.observer_initials ?? "" }
						: undefined
				}
				destinations={destinationsFor({ scope: "organization", sites: [], canManageOrganization: true })}
				initialDestination={{ level: "organization" }}
			/>
		</div>
	);
}
