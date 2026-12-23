import "server-only";

import { ButtonLink } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { PageHeader } from "@/components/contour/PageHeader";
import { ScreenState } from "@/components/contour/ScreenState";
import { LoadFailure } from "@/components/shell/LoadFailure";
import { settle } from "@/lib/workspace/result";

import { readLibrary, readTemplate } from "./read";
import { templatePageHref, templatesHref } from "./template";
import { NewTemplateScreen, TemplateEditorScreen } from "./TemplateEditorScreen";
import { TemplateScreen } from "./TemplateScreen";
import { libraryHref, type LibraryPlace } from "./variable";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NO_ACCESS = {
	project: "Only project managers and viewers can open the project library.",
	organization: "Only organization owners and admins can open the organization library."
} as const;

function crumbs(place: LibraryPlace, last: string) {
	return [
		{ label: "Library", href: libraryHref(place) },
		{ label: "Form templates", href: templatesHref(place) },
		{ label: last }
	];
}

/** While the template's reads are on their way: the page's title and still rows, after the skeleton delay. */
export function TemplateLoading({ place, title = "Form template" }: { place: LibraryPlace; title?: string }) {
	return (
		<div className="flex flex-col gap-6">
			<PageHeader breadcrumbs={crumbs(place, title)} title={title} />
			<Island flush divided={false} title="Variables">
				<ScreenState kind="loading" loadingLabel="Loading the form template…" rows={6} headingLevel={3} />
			</Island>
		</div>
	);
}

/** A template this scope does not see, or no longer has: said plainly, with the way back. */
function TemplateMissing({ place }: { place: LibraryPlace }) {
	return (
		<div className="flex flex-col gap-6">
			<PageHeader breadcrumbs={crumbs(place, "Form template")} title="Form template" />
			<Island flush divided={false}>
				<ScreenState
					kind="empty"
					icon="file-text"
					title="This form template is not in the library"
					body="It may have been deleted. Forms already started from it keep their questions."
					actions={
						<ButtonLink variant="outline" icon="arrow-left" href={templatesHref(place)}>
							Back to the form templates
						</ButtonLink>
					}
				/>
			</Island>
		</div>
	);
}

/**
 * One form template's page, after the gate has decided: the template with its ETag and the scope's library, which
 * names its variables as they are now (C5). Organization owners and admins edit the organization's templates on
 * the organization's page; everyone else, and every Universal template, gets the read-only page. A failed read is
 * a failure state; a template the scope does not see says it is not in the library.
 */
export async function TemplatePage({
	place,
	scopeId,
	placeName,
	templateId,
	canStart = false,
	orgManager = false
}: {
	place: LibraryPlace;
	/** The project's id on a project's page, the organization's on its own. */
	scopeId: string;
	placeName: string;
	templateId: string;
	/** Project managers, on a project's page. */
	canStart?: boolean;
	/** The organization's owners and admins: they edit Organization templates in the organization's library. */
	orgManager?: boolean;
}) {
	const id = templateId.toLowerCase();
	if (!UUID.test(id)) return <TemplateMissing place={place} />;
	const [template, library] = await Promise.all([
		settle(readTemplate(place.scope, scopeId, id)),
		settle(readLibrary(place.scope, scopeId))
	]);
	const failed = !template.ok ? template.failure : !library.ok ? library.failure : null;
	if (failed?.code === "not_found" && !template.ok) return <TemplateMissing place={place} />;
	if (failed || !template.ok || !library.ok)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader breadcrumbs={crumbs(place, "Form template")} title="Form template" />
				{failed && (
					<LoadFailure
						failure={failed}
						what={!template.ok ? "the form template" : "the library"}
						noAccess={NO_ACCESS[place.scope]}
					/>
				)}
			</div>
		);
	if (place.scope === "organization" && orgManager && template.data.level === "organization")
		return (
			<TemplateEditorScreen
				org={place.org}
				placeName={placeName}
				library={library.data}
				template={template.data}
			/>
		);
	return (
		<TemplateScreen
			place={place}
			template={template.data}
			library={library.data}
			placeName={placeName}
			canStart={canStart}
			editHref={
				place.scope === "project" && orgManager && template.data.level === "organization"
					? templatePageHref({ scope: "organization", org: place.org }, template.data.id)
					: null
			}
		/>
	);
}

/** New template: the organization's library, read inside the gate, is all the editor needs to start. */
export async function NewTemplatePage({ org, orgId, placeName }: { org: string; orgId: string; placeName: string }) {
	const place: LibraryPlace = { scope: "organization", org };
	const library = await settle(readLibrary("organization", orgId));
	if (!library.ok)
		return (
			<div className="flex flex-col gap-6">
				<PageHeader breadcrumbs={crumbs(place, "New form template")} title="New form template" />
				<LoadFailure failure={library.failure} what="the library" noAccess={NO_ACCESS.organization} />
			</div>
		);
	return <NewTemplateScreen org={org} placeName={placeName} library={library.data} />;
}
