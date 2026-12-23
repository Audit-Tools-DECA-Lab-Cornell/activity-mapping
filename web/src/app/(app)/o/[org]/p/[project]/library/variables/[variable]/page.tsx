import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/contour/PageHeader";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { type ProjectLibraryAccess, ProjectLibraryGate } from "@/features/library/gates";
import { readProjectLibrary, readProjectVariable, readProjectVariableUsage } from "@/features/library/read";
import { UUID } from "@/features/library/schema";
import { LevelText } from "@/features/library/VariableDetails";
import { VariableNotFound } from "@/features/library/VariableNotFound";
import { VariableScreen } from "@/features/library/VariableScreen";
import { projectHref } from "@/features/shell/navigation";
import { getMe, getProject } from "@/lib/api/workspace";
import { DEFAULT_TIME_ZONE } from "@/lib/time";
import { isNotFound, settle } from "@/lib/workspace/result";

export const metadata: Metadata = { title: "Variable" };

type Params = { org: string; project: string; variable: string };

/**
 * One variable this project can use (WEB-63): its settings, the question as observers see it, and where it is
 * used. It can be changed by whoever the API says may change its level (`can_edit`); everyone else reads it.
 */
export default async function ProjectVariablePage({ params }: { params: Promise<Params> }) {
	const { org, project, variable } = await params;
	return (
		<ProjectLibraryGate org={org} project={project} title="Variable">
			{access => <ProjectVariable org={org} project={project} variable={variable} access={access} />}
		</ProjectLibraryGate>
	);
}

async function ProjectVariable({
	org,
	project,
	variable,
	access
}: Omit<Params, "variable"> & { variable: string; access: ProjectLibraryAccess }) {
	// An address that cannot name a variable is not a page; nothing is asked of the API for it.
	if (!UUID.test(variable)) notFound();
	const id = variable.toLowerCase();
	const { ref, mayChange } = access;
	const libraryHref = projectHref(org, project, "library");
	const breadcrumbs = (current: string) => [{ label: "Library", href: libraryHref }, { label: current }];
	const [library, detail, usage, info, me] = await Promise.all([
		settle(readProjectLibrary(ref.id)),
		settle(readProjectVariable(ref.id, id)),
		settle(readProjectVariableUsage(ref.id, id)),
		settle(getProject(ref.id)),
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
				scope={{ kind: "project", org, project }}
				library={library.data}
				projectId={ref.id}
				libraryHref={libraryHref}
				variablesHref={projectHref(org, project, "library/variables")}
				placeName={ref.name}
				timeZone={info.ok ? info.data.timezone : DEFAULT_TIME_ZONE}
				captureInstant={new Date().toISOString()}
				observer={
					me.ok
						? { userId: me.data.profile.user_id, code: me.data.profile.observer_initials ?? "" }
						: undefined
				}
				detail={detail.data}
				usage={usage}
				canEdit={canEdit}
				reach={mayChange ? "project" : "open"}
			/>
		</div>
	);
}
