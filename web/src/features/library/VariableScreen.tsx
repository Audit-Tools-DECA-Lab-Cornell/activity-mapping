"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { FactsList } from "@/components/contour/FactsList";
import { Icon } from "@/components/contour/Icon";
import { Island } from "@/components/contour/Island";
import { Mono } from "@/components/contour/Mono";
import { Note } from "@/components/contour/Note";
import { PageHeader } from "@/components/contour/PageHeader";
import { StateBadge } from "@/components/contour/StateBadge";
import { TextLink } from "@/components/contour/TextLink";

import { CollectorPreview } from "../forms/CollectorPreview";
import { isZoneForm, toForm } from "../forms/model";
import { draftOf, replaceBody, saveRefusal, type VariableDraft } from "./authoring";
import { replaceOnce } from "./confirm-save";
import { DeleteVariableDialog } from "./DeleteVariableDialog";
import { formatLabel, LEVEL_LABEL, levelLabel } from "./model";
import type { Library, LibraryVariable, VariableDetail, VariableUsage } from "./schema";
import { templatePageHref } from "./template";
import {
	askedFirst,
	dependentsHeading,
	editAccess,
	libraryHref,
	type LibraryPlace,
	linkLevel,
	opensHere,
	previewDefinition,
	scopeWords,
	templatesHeading,
	usageHeading,
	variablePageHref,
	versionHref,
	versionLabel
} from "./variable";
import { LevelText, VariableDetails } from "./VariableDetails";
import { VariableEditor, type VariableSaveOutcome } from "./VariableEditor";

export type VariableScreenProps = {
	place: LibraryPlace;
	/** The project's id on a project's page; null on the organization's. */
	projectId: string | null;
	/** The project or organization, for the preview's header. */
	placeName: string;
	detail: VariableDetail;
	usage: VariableUsage;
	/** The scope's whole library, read once: it names the variables a display rule needs, and the sites. */
	library: Library;
	/** The project's time zone, for a date or time a variable asks for; UTC on the organization's page. */
	timeZone: string;
};

/**
 * One variable (LIBRARY-UI.md 4.3): its settings, the collector preview of this one question, and where it is
 * used. Three columns on wide screens, stacked on narrow ones. Read-only for Universal variables and for anyone
 * the library would refuse, with one line saying why and no disabled buttons. Those who may change it edit its
 * settings in place, save them whole with the ETag of the version the editor's content stands on, or delete it.
 * A stale save keeps the edits on screen; Reload replaces them with the latest, at the person's choice.
 */
export function VariableScreen({ place, projectId, placeName, detail, usage, library, timeZone }: VariableScreenProps) {
	const router = useRouter();
	// The version the editor's content stands on: the one it was opened with, then each one it saved. A newer
	// version read after a save (someone else's) is not adopted, so saving older content over it is refused.
	const [base, setBase] = useState({ etag: detail.etag, revision: detail.revision });
	// Delete changes no content: it goes at the newest version the page knows.
	const newest = base.revision > detail.revision ? base.etag : detail.etag;
	// Reload starts the editor again from the latest, once the page has read it.
	const [editorKey, setEditorKey] = useState(0);
	const reloadWanted = useRef(false);
	useEffect(() => {
		if (!reloadWanted.current) return;
		reloadWanted.current = false;
		setBase({ etag: detail.etag, revision: detail.revision });
		setEditorKey(key => key + 1);
	}, [detail.etag, detail.revision]);
	const byId = useMemo(() => {
		const map = new Map<string, LibraryVariable>(
			library.variables.map(entry => [entry.variable.id, entry.variable])
		);
		// The entity read is the newer word on this one variable.
		map.set(detail.id, detail);
		return map;
	}, [library.variables, detail]);
	const preview = useMemo(() => previewDefinition(detail, byId), [detail, byId]);
	const form = useMemo(() => toForm(preview.raw), [preview.raw]);
	const access = editAccess(detail, usage);
	const sites = library.sites;
	const site = detail.level === "site" ? sites.find(candidate => candidate.id === detail.site_id) : undefined;

	/** Saves the whole variable at the ETag the page holds; what the library answered, in the editor's terms. */
	function save(draft: VariableDraft): Promise<VariableSaveOutcome> {
		const request = {
			org: place.org,
			...(place.scope === "project" ? { project: place.project } : {}),
			variable: detail.id,
			level: detail.level,
			etag: base.etag,
			body: replaceBody(draft)
		};
		return replaceOnce(request, result => {
			switch (result.status) {
				case "saved":
					setBase({ etag: result.variable.etag, revision: result.variable.revision });
					return { status: "saved", variable: result.variable };
				case "refused":
					return { status: "refused", refusal: saveRefusal(result.refusal, byId) };
				case "stale":
					return result;
				case "gone":
				case "failed":
					return { status: "failed", message: result.message };
			}
		});
	}

	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				breadcrumbs={[{ label: "Library", href: libraryHref(place) }, { label: detail.code }]}
				title={detail.settings.label}
				titleAddon={
					<>
						<Mono className="wrap-anywhere text-ink-2">{detail.code}</Mono>
						<span className="type-small text-ink-2">
							<LevelText variable={detail} sites={sites} />
						</span>
					</>
				}
				actions={
					access.kind === "edit" ? (
						<DeleteVariableDialog
							place={place}
							projectId={projectId}
							variable={{ ...detail, etag: newest }}
							sites={sites}
							known={{ templates: usage.templates, variables: usage.dependent_variables }}
						/>
					) : undefined
				}
			/>

			{access.kind === "read-only" && (
				<p className="flex items-start gap-2 type-body text-ink-2">
					<Icon name="lock" size={16} className="mt-1 shrink-0" />
					{access.reason}
				</p>
			)}

			<div className="grid items-start gap-6 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1fr)]">
				{access.kind === "edit" ? (
					<VariableEditor
						key={editorKey}
						mode="edit"
						initial={draftOf(detail)}
						levelText={levelLabel(detail, sites)}
						variables={library.variables.map(entry => entry.variable)}
						templates={usage.templates}
						templateHref={templateId => templatePageHref(place, templateId)}
						timeZone={timeZone}
						save={save}
						onReload={() => {
							if (detail.revision > base.revision) {
								// The page already holds a newer version than the editor: start from it now.
								setBase({ etag: detail.etag, revision: detail.revision });
								setEditorKey(key => key + 1);
							} else reloadWanted.current = true;
							router.refresh();
						}}
						onSaved={() => router.refresh()}
					/>
				) : (
					<Island title="Settings" divided={false}>
						<div className="flex flex-col gap-5">
							<FactsList
								labelWidth="minmax(7rem, 11rem)"
								className="[&_dd]:[overflow-wrap:anywhere]"
								items={[
									{ label: "Code", value: detail.code, mono: true },
									{ label: "Level", value: levelLabel(detail, sites) },
									{ label: "Group", value: detail.group },
									{ label: "Answer format", value: formatLabel(detail.settings.kind) }
								]}
							/>
							<VariableDetails variable={detail} byId={byId} universalNote={false} />
						</div>
					</Island>
				)}

				<section aria-labelledby="variable-preview" className="flex min-w-0 flex-col gap-4">
					<h2 id="variable-preview" className="type-mono-label text-ink-2">
						As observers see it · phone
					</h2>
					<CollectorPreview
						form={form}
						versionLabel={`${detail.code} · library`}
						device="phone"
						focusQuestionId={preview.focusId}
						plan={null}
						zoneId={null}
						siteName={site?.name ?? placeName}
						zoneName={null}
						round={isZoneForm(preview.raw) ? "Inventory round" : "Standard round"}
						mapVersion={null}
					/>
					{preview.before.length > 0 && (
						<p className="type-small wrap-anywhere text-ink-2">
							{askedFirst(preview.before)} Answers here are never saved.
						</p>
					)}
					{preview.missing.length > 0 && (
						<Note tone="attention">
							Its display rule names a variable this library does not list, so the collector view shows
							the question without that rule.
						</Note>
					)}
				</section>

				<Island title="Usage" divided={false} className="lg:col-span-2 xl:col-span-1">
					<UsageBody place={place} projectId={projectId} usage={usage} sites={sites} />
				</Island>
			</div>
		</div>
	);
}

function UsageBody({
	place,
	projectId,
	usage,
	sites
}: {
	place: LibraryPlace;
	projectId: string | null;
	usage: VariableUsage;
	sites: Library["sites"];
}) {
	return (
		<div className="flex flex-col gap-6 wrap-anywhere">
			<div className="flex flex-col gap-3">
				<h3 className="type-body font-semibold text-ink">{usageHeading(place.scope, usage.used_in_forms)}</h3>
				{usage.forms.length > 0 && (
					<ul className="flex flex-col gap-4" aria-label={`Forms ${scopeWords(place.scope)} that use it`}>
						{usage.forms.map(form => (
							<li key={form.form_id} className="flex flex-col gap-1.5">
								<p className="flex flex-wrap items-baseline gap-x-3">
									<span className="type-body text-ink">{form.name}</span>
									<Mono className="text-ink-2">{form.form_code}</Mono>
									{place.scope === "organization" && (
										<span className="type-small text-ink-2">{form.project_code}</span>
									)}
								</p>
								<ul className="flex flex-col gap-1 border-l-2 border-line pl-4">
									{form.versions.map(version => (
										<li key={version.version_id} className="flex flex-wrap items-baseline gap-x-3">
											<TextLink tone="ink" href={versionHref(form, version)}>
												<Mono>{version.version_code}</Mono>
											</TextLink>
											<span className="type-small text-ink-2">{versionLabel(version)}</span>
											<StateBadge kind="form" state={version.state} size="sm" />
										</li>
									))}
								</ul>
							</li>
						))}
					</ul>
				)}
				<p className="type-small text-ink-2">
					Counts only the forms you can open. {usage.forms.length > 0 ? "Each keeps its own copy." : ""}
				</p>
			</div>

			<div className="flex flex-col gap-2 border-t border-rule pt-5">
				<h3 className="type-body font-semibold text-ink">{templatesHeading(usage.templates.length)}</h3>
				{usage.templates.length > 0 && (
					<ul className="flex flex-col gap-1">
						{usage.templates.map(template => (
							<li key={template.id} className="type-body text-ink">
								<TextLink tone="ink" href={templatePageHref(place, template.id)}>
									{template.name}
								</TextLink>{" "}
								<span className="type-small text-ink-2">· {LEVEL_LABEL[template.level]} template</span>
							</li>
						))}
					</ul>
				)}
			</div>

			<div className="flex flex-col gap-2 border-t border-rule pt-5">
				<h3 className="type-body font-semibold text-ink">
					{dependentsHeading(usage.dependent_variables.length)}
				</h3>
				{usage.dependent_variables.length > 0 && (
					<ul className="flex flex-col gap-1">
						{usage.dependent_variables.map(variable => (
							<li key={variable.id} className="flex flex-wrap items-baseline gap-x-3">
								{opensHere(place, projectId, variable) ? (
									<TextLink tone="ink" href={variablePageHref(place, variable.id)}>
										<Mono>{variable.code}</Mono> {variable.label}
									</TextLink>
								) : (
									<span className="type-body text-ink">
										<Mono>{variable.code}</Mono> {variable.label}
									</span>
								)}
								<span className="type-small text-ink-2">{linkLevel(variable, sites)}</span>
							</li>
						))}
					</ul>
				)}
				{usage.dependent_variables.length > 0 && (
					<p className="type-small text-ink-2">Their display rules or answer options follow this variable.</p>
				)}
			</div>
		</div>
	);
}
