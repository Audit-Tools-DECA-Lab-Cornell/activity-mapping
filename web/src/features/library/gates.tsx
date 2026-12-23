import "server-only";

import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/contour/PageHeader";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { OrgNoAccess } from "@/features/org/NoAccess";
import { readOrg } from "@/features/org/read";
import { resolveOrg, resolveProject } from "@/lib/api/workspace";
import { stateOf } from "@/lib/contour";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";
import type { OrgRef, OrgRole, ProjectRef } from "@/lib/workspace/types";

/**
 * Who may open each library page (LIBRARY-UI.md section 3). A page renders its gate first and puts its
 * content inside, so nothing is read for someone the page is not for. Hiding the tab is not enough,
 * because people open addresses directly. Content that reads the library is a function of what the gate
 * resolved: it runs only after the gate has decided, so the request carries the identity it checked.
 */

type Gated<T> = ReactNode | ((ref: T) => ReactNode);

function content<T>(children: Gated<T>, ref: T): ReactNode {
	return typeof children === "function" ? children(ref) : children;
}

/** The organization library and its form templates: owners and admins only. */
export async function OrgLibraryGate({ address, children }: { address: string; children: Gated<OrgRef> }) {
	const found = await readOrg(address);
	if (!found.ok) return <LoadFailure failure={found.failure} what="the library" />;
	if (!orgAbilities(found.data.role).manage)
		return (
			<OrgNoAccess
				what="the library"
				noAccess="Only organization owners and admins can open the organization library."
			/>
		);
	return content(children, found.data);
}

function ProjectNoAccess({ title, message, noAccess }: { title: string; message: string; noAccess: string }) {
	return (
		<div className="flex flex-col gap-6">
			<PageHeader title={title} />
			<LoadFailure
				failure={{ code: "role_required", kind: "rejected", message }}
				what="this page"
				noAccess={noAccess}
			/>
		</div>
	);
}

/**
 * What a project's library page knows about the person once the gate lets them in. `mayChange`: they may add
 * Project and Site variables (project managers, and the organization's owners and admins). `mayChangeOrganization`:
 * they may also add Organization variables. Whether one variable can be changed comes from the API (`can_edit`).
 */
export type ProjectLibraryAccess = {
	readonly ref: ProjectRef;
	readonly orgRole: OrgRole | null;
	readonly mayChange: boolean;
	readonly mayChangeOrganization: boolean;
};

/**
 * A project's library pages. Project managers and viewers may read them, as the API allows (the project
 * layout has already sent observers to the collect page). `change` is for pages that add to the library:
 * project managers, and the organization's owners and admins.
 */
export async function ProjectLibraryGate({
	org,
	project,
	needs = "read",
	title,
	children
}: {
	org: string;
	project: string;
	needs?: "read" | "change";
	/** The page's name, shown above the no-access state. */
	title: string;
	children: Gated<ProjectLibraryAccess>;
}) {
	const [ref, orgRef] = await Promise.all([resolveProject(org, project), resolveOrg(org)]);
	if (!ref) notFound();
	const role = stateOf("role", ref.role).label.toLowerCase();
	if (!projectAbilities(ref.role).read)
		return (
			<ProjectNoAccess
				title={title}
				message={`You are a ${role} on ${ref.name}. Ask a project manager if you need to see the library.`}
				noAccess="Only project managers and viewers can open the project library."
			/>
		);
	const mayChangeOrganization = orgAbilities(orgRef?.role ?? null).manage;
	const mayChange = projectAbilities(ref.role).manage || mayChangeOrganization;
	if (needs === "change" && !mayChange)
		return (
			<ProjectNoAccess
				title={title}
				message={`You are a ${role} on ${ref.name}. Ask a project manager if the library needs a new variable.`}
				noAccess="Only project managers can add variables to the library."
			/>
		);
	return content(children, { ref, orgRole: orgRef?.role ?? null, mayChange, mayChangeOrganization });
}
