import { type Crumb } from "@/components/contour/Breadcrumbs";
import { PageHeader } from "@/components/contour/PageHeader";
import { NotAvailable } from "@/components/shell/NotAvailable";

/** The library pages that are not built yet. The Library page itself lists variables (WEB-62). */
export type LibraryLater = "templates" | "new-variable" | "variable";

export type LibraryNotYetProps = {
	title: string;
	lead?: string;
	/** Ancestors first, the current page last: Library › Form templates. */
	breadcrumbs?: Crumb[];
	/** Where forms are built meanwhile: a project's own Forms tab, or each project's from the organization. */
	place: "project" | "organization";
	/** What this page will do, so the note names it rather than the whole library. */
	feature: LibraryLater;
};

const LATER: Record<LibraryLater, { title: string; reason: string }> = {
	templates: {
		title: "Starting forms from templates",
		reason: "Named lists of library variables that start a new form are still being built."
	},
	"new-variable": {
		title: "Adding a variable",
		reason: "The Library page lists every variable, but new ones cannot be added here yet."
	},
	variable: {
		title: "The variable page",
		reason: "Each variable's settings open from its row on the Library page."
	}
};

/**
 * A library page whose feature is not built yet: the page's name, then one note that says what is
 * missing and where to go meanwhile. No list, no button and nothing that looks like data.
 */
export function LibraryNotYet({ title, lead, breadcrumbs, place, feature }: LibraryNotYetProps) {
	const later = LATER[feature];
	return (
		<div className="flex flex-col gap-6">
			<PageHeader title={title} lead={lead} breadcrumbs={breadcrumbs} />
			<NotAvailable
				title={later.title}
				reason={later.reason}
				instead={
					feature === "variable"
						? undefined
						: place === "project"
							? "Until then, add questions to a form on the Forms tab."
							: "Until then, each project builds its forms on its own Forms tab."
				}
			/>
		</div>
	);
}
