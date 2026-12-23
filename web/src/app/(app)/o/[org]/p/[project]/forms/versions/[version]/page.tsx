import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ButtonLink } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { PageHeader } from "@/components/contour/PageHeader";
import { ScreenState } from "@/components/contour/ScreenState";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { type CollectorContext, DraftEditorScreen, type EditorVersion } from "@/features/forms/DraftEditorScreen";
import { LegacyVersionScreen } from "@/features/forms/LegacyVersionScreen";
import { baseVersionOf, formRows } from "@/features/forms/model";
import type { RawDefinition } from "@/features/forms/raw";
import { projectHref } from "@/features/shell/navigation";
import {
	getFormVersion,
	getMe,
	getProject,
	getSitePlan,
	listForms,
	listSites,
	resolveOrg,
	resolveProject
} from "@/lib/api/workspace";
import { PRODUCT_NAME } from "@/lib/brand";
import { isUnknownSchemaVersion, parseServedDefinition } from "@/lib/forms";
import { readDefinition } from "@/lib/observations/answers";
import { orgAbilities, projectAbilities } from "@/lib/workspace/access";
import { isNotFound, settle } from "@/lib/workspace/result";

type Params = { org: string; project: string; version: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
	const { version } = await params;
	return { title: `Form ${decodeURIComponent(version)}` };
}

/** A definition the editor can open: it has questions, as every version made since the form editor does. */
function isCanonical(definition: Record<string, unknown>): definition is RawDefinition {
	return Array.isArray(definition.questions) && definition.questions.length > 0;
}

/**
 * The form editor for one version. A draft opens for a manager to change; a published or retired version
 * opens read-only. A draft is invisible to everyone else, so a reader who opens one finds it not there.
 * The collector view draws the first site that has a map package; without one it shows no map.
 */
export default async function FormVersionPage({ params }: { params: Promise<Params> }) {
	const { org, project: code, version: raw } = await params;
	const versionCode = decodeURIComponent(raw);
	const ref = await resolveProject(org, code);
	if (!ref) notFound();

	const forms = projectHref(org, code, "forms");
	const detail = await settle(getFormVersion(ref.id, versionCode));
	if (!detail.ok) {
		if (isNotFound(detail.failure))
			return (
				<div className="flex flex-col gap-6">
					<PageHeader
						breadcrumbs={[{ label: "Forms", href: forms }, { label: versionCode }]}
						title="This version is not available"
					/>
					<Island flush>
						<ScreenState
							kind="empty"
							icon="file-text"
							headingLevel={2}
							title={`${versionCode} is not in this project`}
							body="It may have been discarded, or it may be a draft, which only project managers can see."
							actions={
								<ButtonLink href={forms} variant="ink" icon="arrow-left">
									Back to forms
								</ButtonLink>
							}
						/>
					</Island>
				</div>
			);
		return (
			<div className="flex flex-col gap-6">
				<PageHeader title="Form" />
				<LoadFailure failure={detail.failure} what="this form version" />
			</div>
		);
	}

	const version = detail.data;
	const editorVersion: EditorVersion = {
		code: version.code,
		etag: version.etag,
		state: version.state,
		formCode: version.form_code,
		formName: version.form_name
	};

	try {
		parseServedDefinition(version.schema_version, version.definition);
	} catch (error) {
		return (
			<ScreenState
				kind="error"
				icon="file-text"
				title={
					isUnknownSchemaVersion(error)
						? `Update ${PRODUCT_NAME} to use this form`
						: "This form needs attention"
				}
				body="The saved definition has been kept. Ask a project manager to check the form before editing it."
			/>
		);
	}

	if (!isCanonical(version.definition))
		return (
			<LegacyVersionScreen
				org={org}
				project={code}
				version={editorVersion}
				fields={readDefinition(version.definition).questions}
			/>
		);

	const [formList, siteList, projectInfo, identity, orgRef] = await Promise.all([
		settle(listForms(ref.id)),
		settle(listSites(ref.id)),
		settle(getProject(ref.id)),
		settle(getMe()),
		// The same workspace read that found the project, so it answers alike.
		resolveOrg(org)
	]);
	if (!projectInfo.ok) return <LoadFailure failure={projectInfo.failure} what="this project's form settings" />;

	// The version before this one, to mark what changed. Not being able to read it leaves the editor working.
	let base: { code: string; definition: RawDefinition } | null = null;
	let baseProblem: string | null = null;
	if (formList.ok) {
		const row = formRows(formList.data, []).find(form => form.code === version.form_code);
		const before = row ? baseVersionOf(row, version.code) : null;
		if (before) {
			const read = await settle(getFormVersion(ref.id, before.code));
			if (read.ok && isCanonical(read.data.definition))
				base = { code: before.code, definition: read.data.definition };
			else baseProblem = `What changed since ${before.code} cannot be shown right now.`;
		}
	} else baseProblem = "What changed since the version before cannot be shown right now.";

	let collector: CollectorContext = {
		plan: null,
		siteName: "Your site",
		zoneId: null,
		zoneName: null,
		mapVersion: null,
		timeZone: projectInfo.data.timezone,
		captureInstant: new Date().toISOString(),
		...(identity.ok
			? {
					observer: {
						userId: identity.data.profile.user_id,
						code: identity.data.profile.observer_initials ?? ""
					}
				}
			: {})
	};
	if (siteList.ok) {
		const site = siteList.data.find(candidate => candidate.package !== null);
		if (site?.package) {
			const plan = await settle(getSitePlan(ref.id, site.package.package_id, site.name));
			const drawn = plan.ok ? plan.data : null;
			const zone = drawn?.zones[0];
			collector = {
				...collector,
				plan: drawn,
				siteName: site.name,
				zoneId: zone?.id ?? null,
				zoneName: zone?.name ?? null,
				mapVersion: `v${site.package.package_version}`
			};
		}
	}

	return (
		<DraftEditorScreen
			// A fresh editor for each version, so its edits never carry over.
			key={version.code}
			org={org}
			project={code}
			version={editorVersion}
			definition={version.definition}
			base={base}
			baseProblem={baseProblem}
			canManage={projectAbilities(ref.role).manage}
			// Owners and admins may also save a question to the organization's library (LIBRARY-UI.md 5.3).
			canManageOrganization={orgAbilities(orgRef?.role ?? null).manage}
			collector={collector}
		/>
	);
}
