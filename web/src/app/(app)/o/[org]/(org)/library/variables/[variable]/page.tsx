import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/contour/PageHeader";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { OrgLibraryGate } from "@/features/library/gates";
import { readOrgLibrary, readOrgVariable, readOrgVariableUsage } from "@/features/library/read";
import { UUID } from "@/features/library/schema";
import { LevelText } from "@/features/library/VariableDetails";
import { VariableNotFound } from "@/features/library/VariableNotFound";
import { VariableScreen } from "@/features/library/VariableScreen";
import { orgHref } from "@/features/shell/navigation";
import { getMe } from "@/lib/api/workspace";
import { isNotFound, settle } from "@/lib/workspace/result";
import type { OrgRef } from "@/lib/workspace/types";

export const metadata: Metadata = { title: "Variable" };

type Params = { org: string; variable: string };

/**
 * One Universal or Organization variable, for the organization's owners and admins (WEB-63). Organization
 * variables can be changed here; Universal ones are read-only for everyone.
 */
export default async function OrgVariablePage({ params }: { params: Promise<Params> }) {
	const { org, variable } = await params;
	return (
		<OrgLibraryGate address={org}>
			{orgRef => <OrgVariable org={org} variable={variable} orgRef={orgRef} />}
		</OrgLibraryGate>
	);
}

async function OrgVariable({ org, variable, orgRef }: Params & { orgRef: OrgRef }) {
	// An address that cannot name a variable is not a page; nothing is asked of the API for it.
	if (!UUID.test(variable)) notFound();
	const id = variable.toLowerCase();
	const libraryHref = orgHref(org, "library");
	const breadcrumbs = (current: string) => [{ label: "Library", href: libraryHref }, { label: current }];
	const [library, detail, usage, me] = await Promise.all([
		settle(readOrgLibrary(orgRef.id)),
		settle(readOrgVariable(orgRef.id, id)),
		settle(readOrgVariableUsage(orgRef.id, id)),
		settle(getMe())
	]);
	if (!detail.ok && isNotFound(detail.failure))
		return <VariableNotFound libraryHref={libraryHref} breadcrumbs={breadcrumbs("Variable")} />;
	if (!library.ok)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader title="Variable" breadcrumbs={breadcrumbs("Variable")} />
				<LoadFailure failure={library.failure} what="the library" />
			</div>
		);
	if (!detail.ok)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader title="Variable" breadcrumbs={breadcrumbs("Variable")} />
				<LoadFailure failure={detail.failure} what="this variable" />
			</div>
		);
	const entry = library.data.variables.find(candidate => candidate.variable.id.toLowerCase() === id);
	// The list says who may change it; the usage read, when it answered, must agree.
	const canEdit = (entry?.can_edit ?? false) && (usage.ok ? usage.data.can_edit : true);
	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				title={detail.data.code}
				titleMono
				titleAddon={
					<span className="type-small text-ink-2">
						<LevelText variable={detail.data} sites={library.data.sites} />
					</span>
				}
				lead={detail.data.settings.label}
				breadcrumbs={breadcrumbs(detail.data.code)}
			/>
			<VariableScreen
				mode="edit"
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
				detail={detail.data}
				usage={usage}
				canEdit={canEdit}
				reach="project"
			/>
		</div>
	);
}
