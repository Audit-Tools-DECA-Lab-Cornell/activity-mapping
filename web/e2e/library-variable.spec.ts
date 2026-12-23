import { expect, type Page, test } from "@playwright/test";

import type { RawQuestion } from "../src/features/forms/raw";
import { blankDefinition } from "../src/features/forms/starter";
import { FORM_SCHEMA_VERSION } from "../src/lib/forms/definition";
import { api } from "./support/api";
import { authFile } from "./support/auth";
import {
	checkedUuid,
	expectAxeClean,
	putVariables,
	removeVariables,
	siteIdOf,
	sql,
	type SyntheticVariable,
	universalIdOf
} from "./support/library";
import { loopbackOrigin, manifest, orgPath, projectPath, SEED } from "./support/manifest";

/**
 * Plan WEB-63: the variable page (LIBRARY-UI.md 4.3) and deleting a variable. Local stack only.
 *
 * The page reads the variable with its ETag, its usage and the scope's library, all through the API as the
 * signed-in person. This file writes synthetic Project, Site and Organization variables straight into the
 * local database for its run and removes them after, so the run does not depend on the create screens
 * (`library-authoring.spec.ts`).
 * A form of its own holds a tagged copy of one of them, so usage has a saved form to list; forms cannot be
 * deleted, so later runs find and reuse it.
 *
 * Deleting goes to the API's `DELETE …/variables/{id}` (contract "Endpoints"). The tests that delete run
 * only when the local API advertises that route, and say so when skipped: this file never fakes a delete.
 */

const SOURCE = "Synthetic local acceptance row";
const id = (n: number) => `7e630000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PARENT = { id: id(1), code: "SynthParent1", label: "Synthetic parent answer" };
const CHILD = { id: id(2), code: "SynthChild1", label: "Synthetic follow-up" };
const SITE_RULE = { id: id(3), code: "SynthSiteRun1", label: "Synthetic site running detail" };
const ORG_LONE = { id: id(4), code: "SynthOrgLone1", label: "Synthetic organization note" };
const LONE = { id: id(5), code: "SynthLone1", label: "Synthetic standalone note" };
const STALE = { id: id(6), code: "SynthStale1", label: "Synthetic note changed meanwhile" };
const LATE = { id: id(7), code: "SynthLate1", label: "Synthetic note needed meanwhile" };
const LATE_CHILD = { id: id(8), code: "SynthLateChild1", label: "Synthetic rule added meanwhile" };
const MISSING = "3f0c1a52-6a55-4a37-9d57-1c5c7c2f9a10";
const USAGE_FORM = { code: "library-usage-check", name: "Library usage check" };

const UNIVERSAL_READ_ONLY = "Universal variables are the same for every organization and cannot be changed here.";
const FORMS_KEEP_COPY = "Forms that already use this variable keep their copy.";
const STALE_COPY = "This variable changed since you opened it. Reload to see the latest.";

function text(label: string, column: string, more: Record<string, unknown> = {}) {
	return { label, exportColumn: column, kind: "text", maxLength: 200, source: SOURCE, ...more };
}

function syntheticRows(): SyntheticVariable[] {
	const { organizationId, projectId } = manifest();
	const project = { level: "project" as const, organizationId, projectId, group: "Synthetic Details" };
	return [
		{
			...project,
			id: PARENT.id,
			code: PARENT.code,
			section: "Child",
			settings: {
				label: PARENT.label,
				exportColumn: "Synthetic_Parent",
				kind: "one",
				options: [
					{ code: "yes", label: "Yes" },
					{ code: "no", label: "No" }
				],
				source: SOURCE
			}
		},
		{
			...project,
			id: CHILD.id,
			code: CHILD.code,
			section: "Child",
			settings: text(CHILD.label, "Synthetic_Child", {
				dependsOn: { kind: "equals", question: PARENT.id, option: "yes" }
			})
		},
		{
			...project,
			level: "site",
			siteId: siteIdOf(SEED.sites.fallCreek),
			id: SITE_RULE.id,
			code: SITE_RULE.code,
			section: "Play",
			settings: text(SITE_RULE.label, "Synthetic_Site_Run", {
				dependsOn: { kind: "equals", question: universalIdOf("PlayType1"), option: "physical" }
			})
		},
		{
			id: ORG_LONE.id,
			level: "organization",
			organizationId,
			code: ORG_LONE.code,
			group: "Synthetic Details",
			section: "Record",
			settings: text(ORG_LONE.label, "Synthetic_Org_Note")
		},
		{ ...project, id: LONE.id, code: LONE.code, section: "Record", settings: text(LONE.label, "Synthetic_Lone") },
		{
			...project,
			id: STALE.id,
			code: STALE.code,
			section: "Record",
			settings: text(STALE.label, "Synthetic_Stale")
		},
		{ ...project, id: LATE.id, code: LATE.code, section: "Record", settings: text(LATE.label, "Synthetic_Late") }
	];
}

const ALL = [PARENT, CHILD, SITE_RULE, ORG_LONE, LONE, STALE, LATE, LATE_CHILD].map(each => each.id);

/** The form whose draft holds a tagged copy of the synthetic parent: made once, found again on later runs. */
async function ensureUsageForm(): Promise<void> {
	const forms = await api<{ code: string }[]>("manager", "GET", `/v1/projects/${manifest().projectId}/forms`);
	if (forms.some(form => form.code === USAGE_FORM.code)) return;
	const definition = blankDefinition(USAGE_FORM.code, USAGE_FORM.name);
	const copy: RawQuestion = {
		id: "Synthetic_Parent",
		code: PARENT.code,
		exportColumn: "Synthetic_Parent",
		act: "Child",
		label: PARENT.label,
		kind: "one",
		options: [
			{ code: "yes", label: "Yes" },
			{ code: "no", label: "No" }
		],
		source: SOURCE,
		librarySource: {
			variableId: PARENT.id,
			level: "project",
			code: PARENT.code,
			copiedRevision: 1,
			copiedAt: "2026-12-17T12:00:00Z",
			edited: false
		}
	};
	await api("manager", "POST", `/v1/projects/${manifest().projectId}/forms`, {
		code: USAGE_FORM.code,
		name: USAGE_FORM.name,
		schema_version: FORM_SCHEMA_VERSION,
		definition: { ...definition, questions: [copy, ...definition.questions] }
	});
}

/** How many of this project's forms have a saved version holding a copy of the variable: the API's count. */
function savedFormsUsing(variableId: string): number {
	const project = checkedUuid(manifest().projectId);
	const variable = checkedUuid(variableId);
	const [[count = "0"] = []] = sql(
		`SELECT count(DISTINCT v.form_id) FROM fieldmaps.form_versions v
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.definition->'questions') = 'array'
			THEN v.definition->'questions' ELSE '[]'::jsonb END) q(value)
		WHERE v.schema_version = 3 AND v.project_id = '${project}'
		AND q.value->'librarySource'->>'variableId' = '${variable}'`
	);
	return Number(count);
}

function stillThere(variableId: string): boolean {
	const [[count = "0"] = []] = sql(
		`SELECT count(*) FROM fieldmaps.library_variables WHERE id = '${checkedUuid(variableId)}'`
	);
	return count === "1";
}

/** Whether the local API offers the contract's delete. Asked once; a test that needs it says why it skipped. */
let deleteOffered: boolean | null = null;
async function deleteRoute(): Promise<boolean> {
	if (deleteOffered !== null) return deleteOffered;
	const origin = loopbackOrigin(manifest().apiUrl, "The API address");
	const response = await fetch(`${origin}/openapi.json`, { signal: AbortSignal.timeout(20_000) });
	const document = (await response.json()) as { paths?: Record<string, Record<string, unknown>> };
	deleteOffered = Boolean(document.paths?.["/v1/projects/{project_id}/library/variables/{variable_id}"]?.delete);
	return deleteOffered;
}
async function needsDelete() {
	test.skip(
		!(await deleteRoute()),
		"The local API does not offer DELETE …/library/variables/{id}: start it from this checkout, with its migrations."
	);
}

test.beforeAll(async () => {
	putVariables(syntheticRows());
	await ensureUsageForm();
});
test.afterAll(() => removeVariables(ALL));

const main = (page: Page) => page.getByRole("main");
const settings = (page: Page) => page.getByRole("region", { name: "Settings" });
const usage = (page: Page) => page.getByRole("region", { name: "Usage" });
const collector = (page: Page) => page.getByRole("region", { name: /As observers see it/ });
const deleteButton = (page: Page) => main(page).getByRole("button", { name: "Delete variable", exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
const projectVariable = (variableId: string) => projectPath(`library/variables/${variableId}`);
const orgVariable = (variableId: string) => orgPath(`library/variables/${variableId}`);

/** Turns Dusk on or off the way the account menu does, then reloads so it applies before paint. */
async function showTheme(page: Page, theme: "day" | "dusk") {
	await page.evaluate(choice => {
		try {
			localStorage.setItem("fm-theme", choice);
		} catch {
			// Storage refused: the attribute below still applies the theme for this load.
		}
		document.documentElement.setAttribute("data-theme", choice);
	}, theme);
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function noSidewaysScroll(page: Page, what: string) {
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
		`${what}: no sideways scroll`
	).toBe(true);
}

test.describe("a project manager who is not an owner or admin", () => {
	test.use({ storageState: authFile("manager") });

	test("opens a Universal variable read-only, with its settings, the collector view and its usage, in Day and Dusk", async ({
		page
	}) => {
		await page.goto(projectPath("library"));
		await page.getByRole("link", { name: "Child Age range", exact: true }).first().click();
		await expect(page).toHaveURL(url => url.pathname === projectVariable(universalIdOf("Age1")));
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Child Age range");
		await expect(main(page)).toContainText(UNIVERSAL_READ_ONLY);
		// No disabled stand-ins: a read-only page has no change controls at all.
		await expect(main(page).getByRole("button", { name: /delete|edit|save|discard/i })).toHaveCount(0);
		await expect(settings(page)).toContainText("Child_AgeRange");
		await expect(settings(page)).toContainText("age_0_2");
		await expect(collector(page)).toContainText("Child Age range");
		await expect(usage(page)).toContainText("in this project");
		await expect(
			page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Library" })
		).toHaveAttribute("href", projectPath("library"));
		await noSidewaysScroll(page, "a Universal variable");
		await expectAxeClean(page, "a Universal variable's page in Day");
		await showTheme(page, "dusk");
		// The page arrives in parts after a reload: axe reads the collector view once it is there and has faded in.
		await expect(collector(page)).toContainText("Child Age range");
		await expectAxeClean(page, "a Universal variable's page in Dusk");
		await showTheme(page, "day");
	});

	test("lists each saved form that uses a variable once, its versions linked, and the variable whose rule needs it", async ({
		page
	}) => {
		const count = savedFormsUsing(PARENT.id);
		expect(count, "the usage form holds a tagged copy").toBeGreaterThan(0);
		await page.goto(projectVariable(PARENT.id));
		await expect(usage(page)).toContainText(
			count === 1 ? "Used in 1 form in this project" : `Used in ${count} forms in this project`
		);
		await expect(usage(page)).toContainText(USAGE_FORM.name);
		const version = usage(page).getByRole("link", { name: `${USAGE_FORM.code}-v1` });
		await expect(version).toHaveAttribute("href", projectPath(`forms/versions/${USAGE_FORM.code}-v1`));
		await expect(usage(page)).toContainText("Counts only the forms you can open.");
		await expect(usage(page)).toContainText("Needed by 1 variable");

		// The dependent opens on its own page, and its collector view asks the parent first.
		await usage(page)
			.getByRole("link", { name: new RegExp(CHILD.code) })
			.click();
		await expect(page).toHaveURL(url => url.pathname === projectVariable(CHILD.id));
		await expect(settings(page)).toContainText(`Show when “${PARENT.code} · ${PARENT.label}” is “Yes”.`);
		await expect(collector(page)).toContainText(PARENT.label);
		await expect(main(page)).toContainText(
			`Observers answer ${PARENT.code} first, because this question depends on it.`
		);
		await expectAxeClean(page, "a variable whose rule needs another");
	});

	test("a Universal variable a site's rule needs names that variable, with the site", async ({ page }) => {
		await page.goto(projectVariable(universalIdOf("PlayType1")));
		const dependent = usage(page).getByRole("listitem").filter({ hasText: SITE_RULE.code });
		await expect(dependent).toContainText(`Site · ${SEED.siteNames.fallCreek}`);
		await expect(dependent.getByRole("link")).toHaveAttribute("href", projectVariable(SITE_RULE.id));
	});

	test("delete is refused before asking while another variable's rule needs it, by keyboard, and focus returns", async ({
		page
	}) => {
		await page.goto(projectVariable(PARENT.id));
		await expect(settings(page).getByRole("button", { name: "Save changes" })).toBeVisible();
		await deleteButton(page).focus();
		await page.keyboard.press("Enter");
		await expect(dialog(page)).toBeVisible();
		await expect(dialog(page)).toContainText(`Delete ${PARENT.code}?`);
		await expect(dialog(page)).toContainText(
			`${CHILD.code}'s display rule needs this variable. Change that rule first.`
		);
		await expect(dialog(page).getByRole("link", { name: new RegExp(CHILD.code) })).toHaveAttribute(
			"href",
			projectVariable(CHILD.id)
		);
		await expect(dialog(page).getByRole("button", { name: "Delete variable" })).toHaveCount(0);
		await expectAxeClean(page, "a delete blocked by a dependent");
		await page.keyboard.press("Escape");
		await expect(dialog(page)).toHaveCount(0);
		await expect(deleteButton(page)).toBeFocused();
		expect(stillThere(PARENT.id)).toBe(true);
	});

	test("asks before deleting, says forms keep their copy, and Keep it changes nothing", async ({ page }) => {
		await page.goto(projectVariable(LONE.id));
		await deleteButton(page).click();
		await expect(dialog(page)).toContainText(FORMS_KEEP_COPY);
		await expect(dialog(page)).toContainText("This cannot be undone.");
		await expectAxeClean(page, "the delete question");
		await dialog(page).getByRole("button", { name: "Keep it" }).click();
		await expect(dialog(page)).toHaveCount(0);
		await expect(deleteButton(page)).toBeFocused();
		expect(stillThere(LONE.id)).toBe(true);
	});

	test("sees Organization variables read-only, with who may change them, and no delete", async ({ page }) => {
		await page.goto(projectVariable(ORG_LONE.id));
		await expect(main(page)).toContainText(
			"Organization variables are changed by the organization's owners and admins."
		);
		await expect(deleteButton(page)).toHaveCount(0);
	});

	test("an identity the library does not hold says so, with the way back", async ({ page }) => {
		for (const address of [projectVariable(MISSING), projectPath("library/variables/not-a-variable")]) {
			const response = await page.goto(address);
			expect(response?.status(), address).toBe(200);
			await expect(main(page)).toContainText("This variable is not in the library");
			await expect(main(page).getByRole("link", { name: "Back to the library" })).toHaveAttribute(
				"href",
				projectPath("library")
			);
		}
		await expectAxeClean(page, "a variable not in the library");
	});

	test("deletes a project variable: the row leaves the library and forms keep their copies", async ({ page }) => {
		await needsDelete();
		await page.goto(projectVariable(LONE.id));
		await deleteButton(page).click();
		await dialog(page).getByRole("button", { name: "Delete variable" }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
		await expect(page.getByRole("status").filter({ hasText: `${LONE.code} is deleted` })).toBeVisible();
		await expect(main(page)).not.toContainText(LONE.label);
		expect(stillThere(LONE.id)).toBe(false);
	});

	test("a page older than the variable is refused, keeps the dialog, and Reload shows the latest", async ({
		page
	}) => {
		await needsDelete();
		await page.goto(projectVariable(STALE.id));
		sql(`UPDATE fieldmaps.library_variables SET revision = revision + 1 WHERE id = '${checkedUuid(STALE.id)}'`);
		await deleteButton(page).click();
		await dialog(page).getByRole("button", { name: "Delete variable" }).click();
		await expect(dialog(page)).toContainText(`Nothing was deleted. ${STALE_COPY}`);
		expect(stillThere(STALE.id)).toBe(true);
		await dialog(page).getByRole("button", { name: "Reload" }).click();
		await expect(dialog(page)).toHaveCount(0);
		await deleteButton(page).click();
		await dialog(page).getByRole("button", { name: "Delete variable" }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
		expect(stillThere(STALE.id)).toBe(false);
	});

	test("a rule added after the page was read is named by the library's refusal, with no delete button", async ({
		page
	}) => {
		await needsDelete();
		await page.goto(projectVariable(LATE.id));
		const { organizationId, projectId } = manifest();
		putVariables([
			{
				id: LATE_CHILD.id,
				level: "project",
				organizationId,
				projectId,
				code: LATE_CHILD.code,
				group: "Synthetic Details",
				section: "Record",
				settings: text(LATE_CHILD.label, "Synthetic_Late_Child", {
					dependsOn: { kind: "answered", question: LATE.id }
				})
			}
		]);
		await deleteButton(page).click();
		await dialog(page).getByRole("button", { name: "Delete variable" }).click();
		await expect(dialog(page)).toContainText(
			`${LATE_CHILD.code}'s display rule needs this variable. Change that rule first.`
		);
		await expect(dialog(page).getByRole("button", { name: "Delete variable" })).toHaveCount(0);
		expect(stillThere(LATE.id)).toBe(true);
	});
});

test.describe("a site's page", () => {
	test.use({ storageState: authFile("viewer") });

	test("links to the site's variables in the project library, with their count", async ({ page }) => {
		const siteId = siteIdOf(SEED.sites.fallCreek);
		const [[count = "0"] = []] = sql(
			`SELECT count(*) FROM fieldmaps.library_variables WHERE level = 'site' AND site_id = '${checkedUuid(siteId)}'`
		);
		await page.goto(projectPath(`sites/${SEED.sites.fallCreek}`));
		const link = main(page).getByRole("link", { name: `Site variables (${count})` });
		await expect(link).toHaveAttribute("href", projectPath(`library?level=site-${siteId}`));
		await link.click();
		await expect(page.getByRole("group", { name: "Level" }).getByRole("button", { pressed: true })).toContainText(
			SEED.siteNames.fallCreek
		);
		await expect(main(page)).toContainText(SITE_RULE.label);
	});
});

test.describe("a viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("reads a project variable and its usage, with who may change it and no change controls", async ({ page }) => {
		await page.goto(projectVariable(PARENT.id));
		await expect(main(page)).toContainText("This project's variables are changed by its managers.");
		await expect(usage(page)).toContainText("Needed by 1 variable");
		await expect(main(page).getByRole("button", { name: /delete|edit|save|discard/i })).toHaveCount(0);
		await expect(main(page)).not.toContainText("not available yet");
		await expectAxeClean(page, "a viewer's variable page");
	});
});

test.describe("the owner", () => {
	test.use({ storageState: authFile("owner") });

	test("may delete an Organization variable from the organization's library and from a project's", async ({
		page
	}) => {
		await page.goto(orgVariable(ORG_LONE.id));
		await expect(deleteButton(page)).toBeVisible();
		await expect(usage(page)).toContainText("in this organization");
		await expect(
			page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Library" })
		).toHaveAttribute("href", orgPath("library"));
		await expectAxeClean(page, "an Organization variable on the organization's page");
		await page.goto(projectVariable(ORG_LONE.id));
		await expect(deleteButton(page)).toBeVisible();
	});

	test("sees Universal read-only on the organization's page, and a project's variable is not in it", async ({
		page
	}) => {
		await page.goto(orgVariable(universalIdOf("Age1")));
		await expect(main(page)).toContainText(UNIVERSAL_READ_ONLY);
		await expect(deleteButton(page)).toHaveCount(0);
		await page.goto(orgVariable(PARENT.id));
		await expect(main(page)).toContainText("This variable is not in the library");
	});
});

test.describe("an admin", () => {
	test.use({ storageState: authFile("admin") });

	test("deletes an Organization variable from the organization's library", async ({ page }) => {
		await page.goto(orgVariable(ORG_LONE.id));
		await expect(deleteButton(page)).toBeVisible();
		await needsDelete();
		await deleteButton(page).click();
		await dialog(page).getByRole("button", { name: "Delete variable" }).click();
		await expect(page).toHaveURL(url => url.pathname === orgPath("library"));
		expect(stillThere(ORG_LONE.id)).toBe(false);
	});
});

test.describe("at 1024 px", () => {
	test.use({ storageState: authFile("manager"), viewport: { width: 1024, height: 768 } });

	test("settings and the collector view sit side by side with usage below, without sideways scroll", async ({
		page
	}, testInfo) => {
		test.skip(testInfo.project.name !== "desktop-1440", "Checked once, from the desktop project.");
		await page.goto(projectVariable(CHILD.id));
		// Measured once shown: while the page is still arriving, its sections have no box.
		for (const section of [settings(page), collector(page), usage(page)]) await expect(section).toBeVisible();
		const [settingsBox, collectorBox, usageBox] = await Promise.all([
			settings(page).boundingBox(),
			collector(page).boundingBox(),
			usage(page).boundingBox()
		]);
		expect(settingsBox && collectorBox && Math.abs(settingsBox.y - collectorBox.y) < 40).toBe(true);
		expect(usageBox && settingsBox && usageBox.y > settingsBox.y).toBe(true);
		await noSidewaysScroll(page, "at 1024 px");
		await expectAxeClean(page, "the variable page at 1024 px");
	});
});
