import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ButtonLink } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { PageHeader } from "@/components/contour/PageHeader";
import { ScreenState } from "@/components/contour/ScreenState";
import { LoadFailure } from "@/components/shell/LoadFailure";
import type { EditorVersion } from "@/features/forms/DraftEditorScreen";
import {
	baseVersionOf,
	deliveryOf,
	draftChanges,
	flaggedQuestions,
	formRows,
	removedQuestions,
	sitesUsing
} from "@/features/forms/model";
import { PublishScreen } from "@/features/forms/PublishScreen";
import { historicalDefinition, readServed } from "@/features/forms/served";
import { projectHref } from "@/features/shell/navigation";
import { errorCopy } from "@/lib/api/errors";
import { getFormVersion, listForms, listSites, resolveProject } from "@/lib/api/workspace";
import { loadDefinition } from "@/lib/forms";
import { readDefinition } from "@/lib/observations/answers";
import { projectAbilities } from "@/lib/workspace/access";
import { isNotFound, settle } from "@/lib/workspace/result";

type Params = { org: string; project: string; version: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
	const { version } = await params;
	return { title: `Publish ${decodeURIComponent(version)}` };
}

/**
 * Publish: the review before a draft is frozen. Only managers can publish, so anyone else is told so
 * without a draft being asked for. A version that is not a draft any more says what it is instead.
 */
export default async function PublishPage({ params }: { params: Promise<Params> }) {
	const { org, project: code, version: raw } = await params;
	const versionCode = decodeURIComponent(raw);
	const ref = await resolveProject(org, code);
	if (!ref) notFound();
	const forms = projectHref(org, code, "forms");

	if (!projectAbilities(ref.role).manage)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader title="Publish a form" />
				<LoadFailure
					failure={{ code: "role_required", kind: "rejected", message: errorCopy.role_required }}
					what="this page"
					noAccess="Only project managers can publish a form."
				/>
			</div>
		);

	const detail = await settle(getFormVersion(ref.id, versionCode));
	if (!detail.ok) {
		if (!isNotFound(detail.failure))
			return (
				<div className="flex flex-col gap-6">
					<PageHeader title="Publish a form" />
					<LoadFailure failure={detail.failure} what="this form version" />
				</div>
			);
		return (
			<div className="flex flex-col gap-6">
				<PageHeader
					breadcrumbs={[{ label: "Forms", href: forms }, { label: versionCode }]}
					title="Publish a form"
				/>
				<Island flush>
					<ScreenState
						kind="empty"
						icon="file-text"
						headingLevel={2}
						title={`${versionCode} is not in this project`}
						body="It may have been discarded."
						actions={
							<ButtonLink href={forms} variant="ink" icon="arrow-left">
								Back to forms
							</ButtonLink>
						}
					/>
				</Island>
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
	const versionsHref = projectHref(org, code, `forms/versions?form=${encodeURIComponent(version.form_code)}`);

	const { definition, problem } = readServed(version);
	if (problem !== null)
		return (
			<ScreenState
				kind="error"
				icon="file-text"
				title={problem}
				body="The saved definition has been kept. Ask a project manager to check the form before publishing it."
			/>
		);

	if (version.state !== "draft")
		return (
			<div className="flex flex-col gap-6">
				<PageHeader
					breadcrumbs={[
						{ label: "Forms", href: forms },
						{ label: version.form_name, href: versionsHref },
						{ label: version.code }
					]}
					title="Publish a form"
				/>
				<Island flush>
					<ScreenState
						kind="empty"
						icon="lock"
						headingLevel={2}
						title={`${version.code} is already ${version.state}`}
						body="A published version cannot be published again or edited. Start a new draft from the form's versions."
						actions={
							<ButtonLink href={versionsHref} variant="ink" icon="arrow-left">
								Back to the versions
							</ButtonLink>
						}
					/>
				</Island>
			</div>
		);

	const [formList, siteList] = await Promise.all([settle(listForms(ref.id)), settle(listSites(ref.id))]);
	const row = formList.ok ? formRows(formList.data, []).find(form => form.code === version.form_code) : undefined;
	const before = row ? baseVersionOf(row, version.code) : null;
	const baseRead = before ? await settle(getFormVersion(ref.id, before.code)) : null;
	const baseDefinition = (baseRead?.ok ? historicalDefinition(baseRead.data) : null) ?? undefined;

	const olderPublished = (row?.versions ?? [])
		.filter(item => item.state === "published" && item.code !== version.code)
		.map(item => item.code);
	const otherVersionSites = siteList.ok
		? [...new Set(olderPublished)].flatMap(other => sitesUsing(other, siteList.data))
		: [];

	return (
		<PublishScreen
			key={version.etag}
			org={org}
			project={code}
			version={editorVersion}
			review={{
				questions: definition.questions.map(question => ({
					id: question.id,
					label: question.label,
					required: question.required ?? false
				})),
				base: baseDefinition && before ? before.code : null,
				changes: draftChanges(definition, baseDefinition),
				removed: removedQuestions(definition, baseDefinition).map(question => question.label),
				notes: readDefinition(definition).protocolNotes.map(note => ({ ...note })),
				flagged: flaggedQuestions(definition),
				delivery: deliveryOf(definition, version.code),
				olderPublished,
				otherVersionSites,
				problems: [...loadDefinition(definition).problems]
			}}
		/>
	);
}
