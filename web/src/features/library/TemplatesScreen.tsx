import Link from "next/link";
import type { ReactNode } from "react";

import { ButtonLink } from "@/components/contour/Button";
import { Icon } from "@/components/contour/Icon";
import { Island } from "@/components/contour/Island";
import { ScreenState } from "@/components/contour/ScreenState";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/contour/Table";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/labels";

import {
	newTemplateHref,
	ROUND_LABEL,
	sortedTemplates,
	startFormHref,
	templateLevelLabel,
	templatePageHref,
	type TemplateSummary
} from "./template";
import type { LibraryPlace } from "./variable";

export type TemplatesScreenProps = {
	place: LibraryPlace;
	templates: readonly TemplateSummary[];
	/** Organization owners and admins, on the organization's page: New template (6.1). */
	canAdd?: boolean;
	/** Project managers, on a project's page: "Start a form from this" on each row (6.1). */
	canStart?: boolean;
};

/**
 * The Form templates view of the Library page (LIBRARY-UI.md 6.1): Name, Round, Variables and Level, Behaviour
 * first, Universal before the organization's. A name opens the template's page. On a project's page managers
 * start a form from a row; on the organization's, owners and admins add one. Nothing here changes a template.
 */
export function TemplatesScreen({ place, templates, canAdd = false, canStart = false }: TemplatesScreenProps) {
	const rows = sortedTemplates(templates);
	const caption =
		place.scope === "project"
			? "Form templates this project can start from"
			: "Form templates in this organization";
	const start = canStart && place.scope === "project" ? place : null;
	let body: ReactNode;
	if (rows.length === 0)
		body = (
			<ScreenState
				kind="empty"
				icon="file-text"
				headingLevel={3}
				className="border-t border-rule"
				title="No form templates yet"
				body={emptyText(place, canAdd)}
			/>
		);
	else
		body = (
			<>
				<div className="hidden border-t border-rule sm:block">
					<Table caption={caption}>
						<THead>
							<tr>
								<Th>Name</Th>
								<Th>Round</Th>
								<Th>Variables</Th>
								<Th>Level</Th>
								{start && <Th>New form</Th>}
							</tr>
						</THead>
						<TBody>
							{rows.map(template => (
								<Tr key={template.id}>
									<Td>
										<TemplateName place={place} template={template} />
									</Td>
									<Td nowrap>{ROUND_LABEL[template.round]}</Td>
									<Td mono nowrap>
										{plural(template.variable_count, "variable")}
									</Td>
									<Td nowrap>{templateLevelLabel(template.level)}</Td>
									{start && (
										<Td nowrap>
											<StartLink org={start.org} project={start.project} template={template} />
										</Td>
									)}
								</Tr>
							))}
						</TBody>
					</Table>
				</div>
				<ul aria-label={caption} className="divide-y divide-rule border-t border-rule sm:hidden">
					{rows.map(template => (
						<li key={template.id} className="flex flex-col gap-3 px-island-pad py-4">
							<TemplateName place={place} template={template} />
							<dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-1">
								<CardFact label="Round">{ROUND_LABEL[template.round]}</CardFact>
								<CardFact label="Variables" mono>
									{plural(template.variable_count, "variable")}
								</CardFact>
								<CardFact label="Level">{templateLevelLabel(template.level)}</CardFact>
							</dl>
							{start && <StartLink org={start.org} project={start.project} template={template} />}
						</li>
					))}
				</ul>
			</>
		);
	return (
		<Island
			flush
			divided={false}
			title="Form templates"
			meta={plural(rows.length, "template")}
			actions={
				canAdd && place.scope === "organization" ? (
					<ButtonLink variant="primary" icon="plus" href={newTemplateHref(place.org)}>
						New template
					</ButtonLink>
				) : undefined
			}
			footnote={
				place.scope === "project"
					? "A form started from a template copies its variables as they are at that moment. Later changes to the template or the library do not change that form."
					: "Templates list Universal and Organization variables. A form started from one copies them as they are at that moment."
			}>
			{body}
		</Island>
	);
}

function emptyText(place: LibraryPlace, canAdd: boolean): string {
	if (place.scope === "organization")
		return canAdd
			? "There are no Universal templates yet, and this organization has none of its own. Use New template to make one from library variables."
			: "There are no Universal templates yet, and this organization has none of its own.";
	return "There are no Universal templates yet, and this organization has none of its own. Its owners and admins make them in the organization library. A new form can still start blank on the Forms tab.";
}

/** A template's name, opening its page, with its description beneath when it has one. */
function TemplateName({ place, template }: { place: LibraryPlace; template: TemplateSummary }) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<Link
				href={templatePageHref(place, template.id)}
				prefetch={false}
				className="inline-flex min-h-11 w-fit items-center gap-2 text-left font-semibold text-ink underline-offset-4 hover:underline">
				<span>{template.name}</span>
				<Icon name="chevron-right" size={18} className="shrink-0" />
			</Link>
			{template.description.trim() !== "" && (
				<p className="type-small text-ink-2 [overflow-wrap:anywhere]">{template.description}</p>
			)}
		</div>
	);
}

/**
 * "Start a form from this": the Forms page with the New form dialog open on the template. Its name says which
 * template, and starts with the words on the button.
 */
function StartLink({ org, project, template }: { org: string; project: string; template: TemplateSummary }) {
	return (
		<ButtonLink
			variant="outline"
			size="sm"
			icon="plus"
			aria-label={`Start a form from this: ${template.name}`}
			href={startFormHref(org, project, template.id)}>
			Start a form from this
		</ButtonLink>
	);
}

function CardFact({ label, mono = false, children }: { label: string; mono?: boolean; children: ReactNode }) {
	return (
		<div className="col-span-2 grid grid-cols-subgrid items-baseline">
			<dt className="type-mono-label text-ink-2">{label}</dt>
			<dd className={cx("min-w-0 text-ink", mono ? "type-mono-data" : "type-body")}>{children}</dd>
		</div>
	);
}
