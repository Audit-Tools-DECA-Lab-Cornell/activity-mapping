import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { manifest, SEED } from "./manifest";

/**
 * Synthetic library variables for the library specs (WEB-62, WEB-73). The library has no write endpoint
 * yet (DB-23), so a run writes its own Organization, Project and Site rows straight into the local
 * database, the container `pnpm db:start` runs, and removes them afterwards. Universal rows and the
 * workbook's held rows are never touched. Local stack only: there is no hosted counterpart.
 */

const DATABASE_CONTAINER = "supabase_db_field-maps";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Rows of `psql -At` for one statement (or several, run as one transaction), as fields split on `|`. */
export function sql(query: string): string[][] {
	const output = execFileSync(
		"docker",
		[
			"exec",
			"-i",
			DATABASE_CONTAINER,
			"psql",
			"-X",
			"-At",
			"-v",
			"ON_ERROR_STOP=1",
			"-U",
			"postgres",
			"-d",
			"postgres",
			"-c",
			query
		],
		{ encoding: "utf8" }
	);
	return output
		.trim()
		.split("\n")
		.filter(line => line !== "")
		.map(line => line.split("|"));
}

/** A UUID checked before it goes into a query. */
export function checkedUuid(value: string): string {
	if (!UUID.test(value)) throw new Error(`Not a UUID: ${value}`);
	return value;
}

function literal(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

function jsonLiteral(value: unknown): string {
	const text = JSON.stringify(value);
	if (text.includes("$synthetic$")) throw new Error("Settings may not contain the quoting tag.");
	return `$synthetic$${text}$synthetic$::jsonb`;
}

/** The seeded project's site by its code ("fall-creek", "empty-site"). */
export function siteIdOf(code: string): string {
	const project = checkedUuid(manifest().projectId);
	const [[id] = []] = sql(
		`SELECT id FROM fieldmaps.sites WHERE project_id = '${project}' AND code = ${literal(code)}`
	);
	if (!id) throw new Error(`The seed has no site ${code}.`);
	return checkedUuid(id);
}

/** The other organization the seed makes (SEED.otherOrgSlug), for reads that must not touch the main one. */
export function otherOrgId(): string {
	const [[id] = []] = sql(`SELECT id FROM fieldmaps.organizations WHERE slug = ${literal(SEED.otherOrgSlug)}`);
	if (!id) throw new Error(`The seed has no organization ${SEED.otherOrgSlug}.`);
	return checkedUuid(id);
}

export type SyntheticVariable = {
	id: string;
	level: "organization" | "project" | "site";
	organizationId: string;
	projectId?: string;
	siteId?: string;
	code: string;
	group: string;
	section: "Child" | "Social" | "Play" | "Setting" | "Climate" | "Inventory" | "Record";
	/** Stored as given, so a test can also store settings the API will refuse to send. */
	settings: Record<string, unknown>;
};

/** Writes the variables, replacing any left by an earlier run that stopped before its clean-up. */
export function putVariables(variables: readonly SyntheticVariable[]): void {
	if (variables.length === 0) return;
	const ids = variables.map(variable => `'${checkedUuid(variable.id)}'`).join(", ");
	const rows = variables
		.map(variable =>
			[
				`'${checkedUuid(variable.id)}'`,
				literal(variable.level),
				`'${checkedUuid(variable.organizationId)}'`,
				variable.projectId ? `'${checkedUuid(variable.projectId)}'` : "NULL",
				variable.siteId ? `'${checkedUuid(variable.siteId)}'` : "NULL",
				literal(variable.code),
				literal(variable.group),
				literal(variable.section),
				jsonLiteral(variable.settings)
			].join(", ")
		)
		.map(values => `(${values})`)
		.join(",\n");
	sql(
		`DELETE FROM fieldmaps.library_variables WHERE id IN (${ids});
		INSERT INTO fieldmaps.library_variables
			(id, level, organization_id, project_id, site_id, code, group_name, section, settings)
		VALUES ${rows};`
	);
}

/** Removes synthetic variables by id. Never a Universal row: the statement refuses that level. */
export function removeVariables(ids: readonly string[]): void {
	if (ids.length === 0) return;
	const list = ids.map(id => `'${checkedUuid(id)}'`).join(", ");
	sql(`DELETE FROM fieldmaps.library_variables WHERE id IN (${list}) AND level <> 'universal'`);
}

export function universalCount(): number {
	const [[count = "0"] = []] = sql("SELECT count(*) FROM fieldmaps.library_variables WHERE level = 'universal'");
	return Number(count);
}

/** The log scripts/e2e-local.sh writes when it starts the API: one JSON line per request. */
const API_LOG = fileURLToPath(new URL("../../../database/.local/e2e/api.log", import.meta.url));

export type LibraryRead = "listProjectLibraryVariables" | "listOrgLibraryVariables";

/**
 * How many library reads the local API has answered, by status: `null` when this run did not start the
 * API (another process owns it and its log), so a spec can say it could not check rather than pass.
 */
export function libraryReads(operation: LibraryRead): { answered: number; refused: number } | null {
	if (!existsSync(API_LOG)) return null;
	let answered = 0;
	let refused = 0;
	for (const line of readFileSync(API_LOG, "utf8").split("\n")) {
		if (!line.includes(`"operation":"${operation}"`)) continue;
		try {
			const entry = JSON.parse(line) as { status?: number };
			if (entry.status === 200) answered += 1;
			else refused += 1;
		} catch {
			// A line cut short while the API writes it is counted on the next read.
		}
	}
	return { answered, refused };
}
