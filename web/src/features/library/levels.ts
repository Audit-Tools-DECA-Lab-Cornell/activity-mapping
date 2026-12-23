import type { RawQuestion } from "../forms/raw";
import { LEVEL_LABEL, LEVEL_RANK, type LibraryScope, sortedSites } from "./model";
import { parentsOf } from "./pick";
import type { LibraryEntry, LibrarySite, LibraryVariable } from "./schema";
import { variableQuestion } from "./settings";

/**
 * Which library a new variable goes to, and which variables its display rule may name there (LIBRARY-UI.md 4.1,
 * 5.3, C4). A parent must be available wherever its child is, so it lives on the child's level or a higher one:
 * Universal and Organization variables suit every library, a Project variable suits the project and its sites,
 * and a Site variable only its own site. Pure, so the unit tests load it directly.
 */

/** A library a person can add to. Universal is not one: nobody adds to it here. */
export type Destination =
	| { readonly level: "organization" | "project"; readonly siteId?: undefined }
	| { readonly level: "site"; readonly siteId: string };

/** Whether a child saved to `destination` may name `parent` in its display rule or answer options. */
export function parentAllowed(destination: Destination, parent: Pick<LibraryVariable, "level" | "site_id">): boolean {
	switch (parent.level) {
		case "universal":
		case "organization":
			return true;
		case "project":
			return destination.level === "project" || destination.level === "site";
		case "site":
			return destination.level === "site" && parent.site_id?.toLowerCase() === destination.siteId.toLowerCase();
	}
}

/** Every variable that names `id`, directly or through another, so a rule naming one of them would be a loop. */
function dependentsOf(id: string, variables: readonly LibraryVariable[]): Set<string> {
	const found = new Set<string>();
	const queue = [id];
	for (let next = queue.pop(); next !== undefined; next = queue.pop())
		for (const variable of variables) {
			const own = variable.id.toLowerCase();
			if (!found.has(own) && parentsOf(variable).some(parent => parent.toLowerCase() === next)) {
				found.add(own);
				queue.push(own);
			}
		}
	return found;
}

/**
 * The variables a display rule saved to `destination` may name, highest level first and then by code. Editing a
 * variable leaves out itself and every variable that already depends on it. Site parents all share one site, so
 * no site name is needed to order them.
 */
export function eligibleParents(
	destination: Destination,
	entries: readonly LibraryEntry[],
	selfId?: string
): LibraryVariable[] {
	const variables = entries.map(entry => entry.variable);
	const self = selfId?.toLowerCase();
	const excluded = self === undefined ? new Set<string>() : dependentsOf(self, variables).add(self);
	return variables
		.filter(variable => !excluded.has(variable.id.toLowerCase()) && parentAllowed(destination, variable))
		.sort(
			(a, b) =>
				LEVEL_RANK[a.level] - LEVEL_RANK[b.level] ||
				a.code.localeCompare(b.code, "en", { sensitivity: "base", numeric: true }) ||
				a.id.localeCompare(b.id)
		);
}

/**
 * The variables a rule or answer list naming `ids` requires, each once, in the order they are reached: those it
 * names and, through their own rules and answer lists, every variable they need in turn. A form that copies the
 * variable copies all of them, so the API refuses a chain in which two share a data column (DB-23). A name the
 * read does not list is skipped: the API reports it as unavailable on its own.
 */
export function requiredVariables(ids: Iterable<string>, entries: readonly LibraryEntry[]): LibraryVariable[] {
	const byId = new Map(entries.map(({ variable }) => [variable.id.toLowerCase(), variable]));
	const found = new Map<string, LibraryVariable>();
	const queue = [...ids].map(id => id.toLowerCase());
	for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
		const variable = byId.get(next);
		// Identity, not the path that reached it, decides: two rules naming one ancestor count it once.
		if (!variable || found.has(next)) continue;
		found.set(next, variable);
		queue.push(...parentsOf(variable).map(parent => parent.toLowerCase()));
	}
	return [...found.values()];
}

/** A destination in the address and as a radio value: `project`, `organization` or `site-<id>`. */
export function destinationValue(destination: Destination): string {
	return destination.level === "site" ? `site-${destination.siteId}` : destination.level;
}

export type DestinationOption = {
	readonly value: string;
	readonly label: string;
	readonly description: string;
	readonly destination: Destination;
};

const ORGANIZATION: DestinationOption = {
	value: "organization",
	label: LEVEL_LABEL.organization,
	description: "Every project in this organization can use it.",
	destination: { level: "organization" }
};

/**
 * The libraries a person may add to, in the order the level question lists them: Project, each site by name, then
 * Organization for owners and admins. The organization page adds to its own library only.
 */
export function destinationsFor({
	scope,
	sites,
	canManageOrganization
}: {
	readonly scope: LibraryScope;
	readonly sites: readonly LibrarySite[];
	readonly canManageOrganization: boolean;
}): DestinationOption[] {
	if (scope === "organization") return [ORGANIZATION];
	return [
		{
			value: "project",
			label: LEVEL_LABEL.project,
			description: "Only this project's forms can use it.",
			destination: { level: "project" }
		},
		...sortedSites(sites).map(site => ({
			value: `site-${site.id}`,
			label: `Site · ${site.name}`,
			description: "Only this site's forms can use it.",
			destination: { level: "site" as const, siteId: site.id }
		})),
		...(canManageOrganization ? [ORGANIZATION] : [])
	];
}

/**
 * The destination a `level` address value names, as the Library page's filter writes it, or null when it names
 * none this person can add to. An unknown site or Organization without the right gives no preselection.
 */
export function parseDestination(
	param: string | readonly string[] | null | undefined,
	sites: readonly LibrarySite[],
	allowed: { readonly organization: boolean }
): Destination | null {
	const value = typeof param === "string" ? param : param?.[0];
	if (value === "project") return { level: "project" };
	if (value === "organization") return allowed.organization ? { level: "organization" } : null;
	if (!value?.startsWith("site-")) return null;
	const id = value.slice("site-".length).toLowerCase();
	const site = sites.find(candidate => candidate.id.toLowerCase() === id);
	return site ? { level: "site", siteId: site.id } : null;
}

/**
 * Variables as the questions a display rule or answer list can name in the form editor's pieces, each identified
 * by its UUID, so a rule chosen there already names variables the way the library stores it.
 */
export function pseudoQuestions(variables: readonly LibraryVariable[]): RawQuestion[] {
	return variables.map(variable => ({ ...variableQuestion(variable), id: variable.id }));
}
