import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { manifest, SEED } from "./manifest";

/**
 * Synthetic library variables for the library specs (WEB-62, WEB-63, WEB-66, WEB-73). Fixtures a test only
 * reads are written straight into the local database, the container `pnpm db:start` runs, so a spec does not
 * depend on the screens it is checking; what the web itself creates, changes or deletes goes through the
 * page. Both are removed afterwards. Universal rows and the workbook's held rows are never touched. Local
 * stack only: there is no hosted counterpart.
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

/** A stored library variable, or null once it is gone: what a write through the page left behind. */
export type StoredVariable = {
	id: string;
	level: string;
	siteId: string | null;
	code: string;
	group: string;
	section: string;
	revision: number;
	settings: Record<string, unknown>;
};

function storedRows(where: string): StoredVariable[] {
	return sql(
		`SELECT json_build_object('id', id, 'level', level, 'siteId', site_id, 'code', code, 'group', group_name,
			'section', section, 'revision', revision, 'settings', settings)::text
		FROM fieldmaps.library_variables WHERE ${where} ORDER BY code, id`
	).map(([row = "{}"]) => JSON.parse(row) as StoredVariable);
}

export function storedVariable(id: string): StoredVariable | null {
	return storedRows(`id = '${checkedUuid(id)}'`)[0] ?? null;
}

/** This organization's variables (never Universal) with exactly this code, at any level. */
export function variablesByCode(code: string): StoredVariable[] {
	const org = checkedUuid(manifest().organizationId);
	return storedRows(`organization_id = '${org}' AND level <> 'universal' AND code = ${literal(code)}`);
}

/**
 * Removes this organization's non-Universal variables whose code starts with the prefix, so a run's own rows
 * go even when a test stopped part-way. The guard on deleting a variable another one needs lives in the API,
 * not the table, so one statement removes parents and children together. The prefix must be a run's own
 * (a letter, then letters, digits, `_` or `-`, at least four characters), never a code a seed uses.
 */
export function removeVariablesByCodePrefix(prefix: string): void {
	if (!/^[A-Za-z][A-Za-z0-9_-]{3,}$/.test(prefix)) throw new Error(`Not a run prefix: ${prefix}`);
	const org = checkedUuid(manifest().organizationId);
	sql(
		`DELETE FROM fieldmaps.library_variables
		WHERE organization_id = '${org}' AND level <> 'universal' AND starts_with(code, ${literal(prefix)})`
	);
}

export function universalCount(): number {
	const [[count = "0"] = []] = sql("SELECT count(*) FROM fieldmaps.library_variables WHERE level = 'universal'");
	return Number(count);
}

/**
 * The log scripts/e2e-local.sh writes when it starts the API: one JSON line per request. Set `E2E_API_LOG` when
 * the API on :8001 was started another way, or from another checkout, and writes its log elsewhere: a log it no
 * longer writes to would make every count here wrong.
 */
const API_LOG =
	process.env.E2E_API_LOG ?? fileURLToPath(new URL("../../../database/.local/e2e/api.log", import.meta.url));

/** The library's operations, as the API names them in its request log. */
export type LibraryOperation =
	| "listProjectLibraryVariables"
	| "listOrgLibraryVariables"
	| "getProjectLibraryVariable"
	| "getOrgLibraryVariable"
	| "getProjectLibraryVariableUsage"
	| "getOrgLibraryVariableUsage"
	| "createProjectLibraryVariables"
	| "createOrgLibraryVariables"
	| "replaceProjectLibraryVariable"
	| "replaceOrgLibraryVariable"
	| "deleteProjectLibraryVariable"
	| "deleteOrgLibraryVariable";
/** The two list reads, as the earlier specs count them. */
export type LibraryRead = Extract<LibraryOperation, `list${string}`>;

/**
 * How many requests for a library operation the local API has answered (any 2xx: a read's 200, a create's
 * 201, a delete's 204) and refused (anything else): `null` when this run did not start the API (another
 * process owns it and its log), so a spec can say it could not check rather than pass.
 */
export function libraryReads(operation: LibraryOperation): { answered: number; refused: number } | null {
	if (!existsSync(API_LOG)) return null;
	let answered = 0;
	let refused = 0;
	for (const line of readFileSync(API_LOG, "utf8").split("\n")) {
		if (!line.includes(`"operation":"${operation}"`)) continue;
		try {
			const entry = JSON.parse(line) as { status?: number };
			if (entry.status !== undefined && entry.status >= 200 && entry.status < 300) answered += 1;
			else refused += 1;
		} catch {
			// A line cut short while the API writes it is counted on the next read.
		}
	}
	return { answered, refused };
}

/** A Universal variable's identity, by its code: what a synthetic variable's display rule names. */
export function universalIdOf(code: string): string {
	const [[id] = []] = sql(
		`SELECT id FROM fieldmaps.library_variables WHERE level = 'universal' AND code = ${literal(code)}`
	);
	if (!id) throw new Error(`The library has no Universal ${code}.`);
	return checkedUuid(id);
}

/** A Universal variable's stored settings, to compare a copy with. */
export function universalSettingsOf(code: string): Record<string, unknown> {
	const [[settings] = []] = sql(
		`SELECT settings::text FROM fieldmaps.library_variables WHERE level = 'universal' AND code = ${literal(code)}`
	);
	if (!settings) throw new Error(`The library has no Universal ${code}.`);
	return JSON.parse(settings) as Record<string, unknown>;
}

export type Reads = ReturnType<typeof libraryReads>;

/** The library reads so far; when this run did not start the API, says so once, and checks nothing. */
export function readsNow(operation: LibraryOperation): Reads {
	const reads = libraryReads(operation);
	if (!reads)
		test.info().annotations.push({
			type: "not checked",
			description:
				"The API's request log is absent (scripts/e2e-local.sh did not start the API), so request counts were not checked."
		});
	return reads;
}

/** Waits until `added` more reads were answered since `before`, and checks none was refused. */
export async function expectReads(operation: LibraryOperation, before: Reads, added: number, refused = 0) {
	if (!before) return;
	await expect
		.poll(() => libraryReads(operation)?.answered, { message: `${operation} answered` })
		.toBe(before.answered + added);
	expect(libraryReads(operation)?.refused, `${operation} refused`).toBe(before.refused + refused);
}

/**
 * Waits for the page's animations and transitions that end (a toast fading in, the sheet sliding up), so axe
 * measures the colours people see and not a frame part-way through a fade. Endless ones, such as a spinner, are
 * not waited for.
 */
async function settled(page: Page) {
	await page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity)
				.map(animation => animation.finished.catch(() => undefined))
		)
	);
}

/** axe on the page once it has settled, with the honesty scan's rules (WCAG 2.1 A and AA). */
export async function expectAxeClean(page: Page, what: string) {
	await settled(page);
	const results = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
		.exclude("nextjs-portal")
		.analyze();
	expect(
		results.violations.map(
			violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(" ")).join(" | ")}`
		),
		`axe on ${what}`
	).toEqual([]);
}
