"use client";

import { useId, useMemo } from "react";

import { ButtonLink } from "@/components/contour/Button";
import { FactsList } from "@/components/contour/FactsList";
import { Island } from "@/components/contour/Island";
import { Note } from "@/components/contour/Note";
import { PageHeader } from "@/components/contour/PageHeader";
import { TextLink } from "@/components/contour/TextLink";
import { plural } from "@/lib/labels";

import type { Library, LibraryVariable } from "./schema";
import {
	ROUND_LABEL,
	startFormHref,
	templateCopies,
	type TemplateDetail,
	templateLevelLabel,
	templatesHref
} from "./template";
import { TemplatePreview } from "./TemplatePreview";
import { TemplateVariables } from "./TemplateVariables";
import { libraryHref, type LibraryPlace } from "./variable";

export const UNIVERSAL_TEMPLATE_READ_ONLY =
	"Universal templates are the same for every organization and cannot be changed here.";

export type TemplateScreenProps = {
	place: LibraryPlace;
	template: TemplateDetail;
	/** The scope's library, read with the template: it names each referenced variable as it is now (C5). */
	library: Library;
	placeName: string;
	/** Project managers, on a project's page: "Start a form from this" (6.1). */
	canStart?: boolean;
	/** For the organization's owners and admins on a project's page: the template's page in their library. */
	editHref?: string | null;
};

/**
 * One form template, read-only (6.1): its variables in order, each as the library holds it now, and the collector
 * view of a form started from it now. A Universal template, or any template on a project's page, is changed by
 * nobody here; one line says who may, with no disabled controls. Project managers start a form from it.
 */
export function TemplateScreen({
	place,
	template,
	library,
	placeName,
	canStart = false,
	editHref = null
}: TemplateScreenProps) {
	const previewId = useId();
	const byId = useMemo(
		() => new Map<string, LibraryVariable>(library.variables.map(entry => [entry.variable.id, entry.variable])),
		[library.variables]
	);
	const copies = useMemo(
		() => templateCopies(template.variable_ids, byId, template.name),
		[template.variable_ids, byId, template.name]
	);
	const start = canStart && place.scope === "project" ? place : null;
	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				breadcrumbs={[
					{ label: "Library", href: libraryHref(place) },
					{ label: "Form templates", href: templatesHref(place) },
					{ label: template.name }
				]}
				title={template.name}
				lead={template.description.trim() || undefined}
				actions={
					start ? (
						<ButtonLink
							variant="primary"
							icon="plus"
							href={startFormHref(start.org, start.project, template.id)}>
							Start a form from this
						</ButtonLink>
					) : undefined
				}
			/>
			<Note>
				{template.level === "universal" ? (
					UNIVERSAL_TEMPLATE_READ_ONLY
				) : editHref ? (
					<>
						Organization templates are changed in the organization library.{" "}
						<TextLink tone="ink" href={editHref}>
							Open it there
						</TextLink>
					</>
				) : (
					"Organization templates are changed in the organization library by its owners and admins."
				)}
			</Note>
			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
				<Island title="Variables" meta={plural(template.variable_ids.length, "variable")} flush divided={false}>
					<div className="px-island-pad pb-4">
						<FactsList
							labelWidth="minmax(6rem, 9rem)"
							items={[
								{ label: "Round", value: ROUND_LABEL[template.round] },
								{ label: "Level", value: templateLevelLabel(template.level) }
							]}
						/>
					</div>
					<div className="border-t border-rule">
						<TemplateVariables
							place={place}
							ids={template.variable_ids}
							byId={byId}
							sites={library.sites}
						/>
					</div>
					{copies.missing.length > 0 && (
						<div className="border-t border-rule px-island-pad py-4">
							<Note tone="attention">
								{`${plural(copies.missing.length, "variable")} this template lists ${copies.missing.length === 1 ? "is" : "are"} not in the library as it was read. Reload the page to read it again.`}
							</Note>
						</div>
					)}
				</Island>
				<TemplatePreview raw={copies.raw} title={template.name} placeName={placeName} headingId={previewId} />
			</div>
		</div>
	);
}
