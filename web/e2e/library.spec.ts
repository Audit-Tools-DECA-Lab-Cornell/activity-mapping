import { expect, type Locator, type Page, test } from "@playwright/test";

import { authFile } from "./support/auth";
import {
	expectAxeClean,
	expectReads,
	otherOrgId,
	putVariables,
	readsNow,
	removeVariables,
	siteIdOf,
	type SyntheticVariable,
	universalCount
} from "./support/library";
import { manifest, orgPath, projectPath, SEED } from "./support/manifest";
import { hydrated } from "./support/page";
import { scanRoute } from "./support/scan";
import { orgTabs, projectTabs } from "./support/ui";

/**
 * Plans WEB-61 and WEB-62: the Library tab and its addresses (LIBRARY-UI.md section 3), and the variables
 * the project and organization Library pages list (4.2), with how many saved forms use each, and that a row
 * opens the variable's page (4.3, WEB-63; the page itself is library-variable.spec.ts). The older
 * `?variable=<id>` address opens that page. Local stack only.
 *
 * The library has no write endpoint yet, so this file writes three synthetic variables straight into the
 * local database for its run, and removes them after: one Organization variable, a Project `Age1` beside
 * the Universal one, and a Site variable on Fall Creek. The seed's empty site keeps none. A failed read
 * uses a malformed row in the other organization, so no other page is affected.
 */

const ORG_ONLY = "Only organization owners and admins can open the organization library.";
const MANAGERS_ONLY = "Only project managers can add variables to the library.";
const LATER = {
	/** The Form templates view (WEB-68), New template (WEB-69) and a template the library does not hold. */
	orgTemplates: "Form templates every project in this organization can start a form from",
	projectTemplates: "Form templates a new form in this project can start from",
	newTemplate: "Templates hold library variables only.",
	template: "This form template is not in the library",
	/** New variable asks for the level first. */
	newVariable: "The level cannot change after the variable is saved.",
	/** A variable page for an identity the library does not hold. */
	variable: "This variable is not in the library"
};
const SOME_ID = "3f0c1a52-6a55-4a37-9d57-1c5c7c2f9a10";

const ORG_PAGES: [string, string][] = [
	["library/variables/new", LATER.newVariable],
	[`library/variables/${SOME_ID}`, LATER.variable],
	["library/templates", LATER.orgTemplates],
	["library/templates/new", LATER.newTemplate],
	[`library/templates/${SOME_ID}`, LATER.template]
];
const PROJECT_PAGES: [string, string][] = [
	[`library/variables/${SOME_ID}`, LATER.variable],
	["library/templates", LATER.projectTemplates],
	[`library/templates/${SOME_ID}`, LATER.template]
];

const SOURCE = "Synthetic local acceptance row";
/** An address on this run's web origin, for `toHaveURL`, which compares whole addresses. */
const orgPathUrl = (rest: string) => (url: URL) => url.pathname === orgPath(rest);
const projectPathUrl = (rest: string) => (url: URL) => url.pathname === projectPath(rest);
const id = (n: number) => `7e620000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG_TEMP = { id: id(1), code: "SynthTemp1", label: "Synthetic air temperature" };
const PROJECT_AGE = { id: id(2), code: "Age1", label: "Synthetic child age for this project" };
const SITE_SURFACE = { id: id(3), code: "SynthSurface1", label: "Synthetic surface under the event" };
const BROKEN = id(9);
const UNIVERSAL_AGE1 = "Child Age range";

function syntheticRows(): SyntheticVariable[] {
	const { organizationId, projectId } = manifest();
	return [
		{
			id: ORG_TEMP.id,
			level: "organization",
			organizationId,
			code: ORG_TEMP.code,
			group: "Synthetic Conditions",
			section: "Climate",
			settings: {
				label: ORG_TEMP.label,
				exportColumn: "Synthetic_Air_Temp",
				kind: "number",
				numberMode: "decimal",
				min: -40,
				max: 60,
				source: SOURCE
			}
		},
		{
			id: PROJECT_AGE.id,
			level: "project",
			organizationId,
			projectId,
			code: PROJECT_AGE.code,
			group: "Target Child Details",
			section: "Child",
			settings: {
				label: PROJECT_AGE.label,
				exportColumn: "Synthetic_Project_Age",
				kind: "one",
				options: [
					{ code: "under_5", label: "Under 5" },
					{ code: "five_plus", label: "5 or older" }
				],
				source: SOURCE
			}
		},
		{
			id: SITE_SURFACE.id,
			level: "site",
			organizationId,
			projectId,
			siteId: siteIdOf(SEED.sites.fallCreek),
			code: SITE_SURFACE.code,
			group: "Synthetic Surfaces",
			section: "Setting",
			settings: {
				label: SITE_SURFACE.label,
				exportColumn: "Synthetic_Surface",
				kind: "many",
				options: [
					{ code: "grass", label: "Grass" },
					{ code: "sand", label: "Sand" }
				],
				source: SOURCE
			}
		}
	];
}

test.beforeAll(() => putVariables(syntheticRows()));
test.afterAll(() => removeVariables([ORG_TEMP.id, PROJECT_AGE.id, SITE_SURFACE.id, BROKEN]));

async function tabLabels(page: Page, kind: "project" | "organization"): Promise<string[]> {
	const nav = kind === "project" ? projectTabs(page) : orgTabs(page);
	return nav.getByRole("link").allInnerTexts();
}

const variables = (page: Page) => page.getByRole("region", { name: "Variables" });
const chip = (page: Page, name: RegExp) => page.getByRole("group", { name: "Level" }).getByRole("button", { name });
/** The row on wide screens, the card below 640 px: whichever holds this variable's visible link. */
const entryOf = (page: Page, label: string): Locator =>
	page.locator("tr:visible, li:visible").filter({ has: page.getByRole("link", { name: label, exact: true }) });
/** The variables shown, by name, in order. */
const shownLabels = (page: Page) =>
	variables(page)
		.locator('a[href*="/library/variables/"]:not([href*="/library/variables/new"]):visible')
		.allInnerTexts();
/** The variable page's settings island. */
const settingsOf = (page: Page) => page.getByRole("region", { name: "Settings" });

/**
 * How many saved forms use a variable: a column named for the scope on wide screens, the same fact on each
 * card below 640 px, explained once under the list. The synthetic variables are in no form.
 */
async function expectUsage(page: Page, heading: "Used in this project" | "Used in this organization", label: string) {
	const entry = entryOf(page, label);
	if ((page.viewportSize()?.width ?? 0) >= 640)
		await expect(variables(page).getByRole("columnheader", { name: heading, exact: true })).toBeVisible();
	else await expect(entry).toContainText(heading);
	await expect(entry).toContainText("0 forms");
	await expect(page.getByRole("main")).toContainText(
		`${heading} counts the forms whose saved versions hold a copy of the variable, among the forms you can open.`
	);
}

test.describe("the owner", () => {
	test.use({ storageState: authFile("owner") });

	test("has Library as the fourth organization tab and opens every organization library page", async ({ page }) => {
		await page.goto(orgPath());
		expect(await tabLabels(page, "organization")).toEqual(["Projects", "Members", "Library", "Settings"]);

		const response = await page.goto(orgPath("library"));
		expect(response?.status()).toBe(200);
		await expect(variables(page)).toBeVisible();
		for (const [rest, note] of ORG_PAGES) {
			const each = await page.goto(orgPath(rest));
			expect(each?.status(), rest).toBe(200);
			await expect(page.getByRole("main"), rest).toContainText(note);
			await expect(orgTabs(page).getByRole("link", { name: "Library" }), rest).toHaveAttribute(
				"aria-current",
				"page"
			);
		}
	});

	test("reads Universal and Organization variables on the organization page, with one request", async ({ page }) => {
		const universal = universalCount();
		const before = readsNow("listOrgLibraryVariables");
		await page.goto(orgPath("library"));

		await expect(chip(page, /^All/)).toHaveAccessibleName(`All ${universal + 1} variables`);
		await expect(chip(page, /^All/)).toHaveAttribute("aria-pressed", "true");
		await expect(chip(page, /^Universal/)).toHaveAccessibleName(`Universal ${universal} variables`);
		await expect(chip(page, /^Organization/)).toHaveAccessibleName("Organization 1 variable");
		await expect(page.getByRole("group", { name: "Level" }).getByRole("button")).toHaveCount(3);
		await expect(page.getByRole("main")).not.toContainText(PROJECT_AGE.label);
		await expect(page.getByRole("main")).not.toContainText(SITE_SURFACE.label);

		const row = entryOf(page, ORG_TEMP.label);
		await expect(row).toContainText(ORG_TEMP.code);
		await expect(row).toContainText("Organization");
		await expect(row).not.toContainText("read-only");
		await expectUsage(page, "Used in this organization", ORG_TEMP.label);
		await expectReads("listOrgLibraryVariables", before, 1);
		// A row opens the variable's page in the organization library.
		await row.getByRole("link", { name: ORG_TEMP.label }).click();
		await expect(page).toHaveURL(orgPathUrl(`library/variables/${ORG_TEMP.id}`));
		// The owner may change an Organization variable, so its page opens the editor with its settings.
		const details = settingsOf(page);
		await expect(details.getByLabel(/^Data column/)).toHaveValue("Synthetic_Air_Temp");
		await expect(details.getByLabel("Number type")).toHaveValue("decimal");
		await expect(details.getByRole("button", { name: "Save changes" })).toBeVisible();
	});

	test("the organization page passes the honesty scan and axe", async ({ page }, testInfo) => {
		await scanRoute(page, testInfo, orgPath("library"), { name: "library-organization", workspace: true });
	});
});

test.describe("an admin", () => {
	test.use({ storageState: authFile("admin") });

	test("reads the organization library", async ({ page }) => {
		await page.goto(orgPath("library?level=organization"));
		await expect(chip(page, /^Organization/)).toHaveAttribute("aria-pressed", "true");
		expect(await shownLabels(page)).toEqual([ORG_TEMP.label]);
	});
});

test.describe("a project manager who is not an owner or admin", () => {
	test.use({ storageState: authFile("manager") });

	test("has Library directly after Forms and opens every project library page", async ({ page }) => {
		await page.goto(projectPath());
		const labels = await tabLabels(page, "project");
		expect(labels).toHaveLength(9);
		expect(labels.indexOf("Library")).toBe(labels.indexOf("Forms") + 1);

		const response = await page.goto(projectPath("library"));
		expect(response?.status()).toBe(200);
		await expect(variables(page)).toBeVisible();
		for (const [rest, note] of [...PROJECT_PAGES, ["library/variables/new", LATER.newVariable]]) {
			const each = await page.goto(projectPath(rest));
			expect(each?.status(), rest).toBe(200);
			await expect(page.getByRole("main"), rest).toContainText(note);
			await expect(projectTabs(page).getByRole("link", { name: "Library" }), rest).toHaveAttribute(
				"aria-current",
				"page"
			);
		}
	});

	test("sees every level with counts, the empty site, the Universal lock and both Age1 variables", async ({
		page
	}) => {
		const universal = universalCount();
		const before = readsNow("listProjectLibraryVariables");
		await page.goto(projectPath("library"));

		await expect(chip(page, /^All/)).toHaveAccessibleName(`All ${universal + 3} variables`);
		await expect(chip(page, /^Universal/)).toHaveAccessibleName(`Universal ${universal} variables`);
		await expect(chip(page, /^Organization/)).toHaveAccessibleName("Organization 1 variable");
		await expect(chip(page, /^Project/)).toHaveAccessibleName("Project 1 variable");
		await expect(chip(page, /Empty test site/)).toHaveAccessibleName("Site: Empty test site 0 variables");
		await expect(chip(page, /Fall Creek test site/)).toHaveAccessibleName("Site: Fall Creek test site 1 variable");

		// Universal rows carry the lock; the others do not.
		await expect(entryOf(page, UNIVERSAL_AGE1)).toContainText("Universal, read-only");
		await expect(entryOf(page, ORG_TEMP.label)).not.toContainText("read-only");
		await expectUsage(page, "Used in this project", PROJECT_AGE.label);
		await expectUsage(page, "Used in this project", SITE_SURFACE.label);

		// Two variables share the code Age1: two rows, each its own level, each opening its own page.
		const universalAge = entryOf(page, UNIVERSAL_AGE1);
		const projectAge = entryOf(page, PROJECT_AGE.label);
		await expect(universalAge).toContainText("Age1");
		await expect(projectAge).toContainText("Age1");
		await expect(projectAge).toContainText("Project");
		await expect(projectAge.getByRole("link", { name: PROJECT_AGE.label })).toHaveAttribute(
			"href",
			projectPath(`library/variables/${PROJECT_AGE.id}`)
		);
		await expect(universalAge.getByRole("link", { name: UNIVERSAL_AGE1 })).not.toHaveAttribute(
			"href",
			projectPath(`library/variables/${PROJECT_AGE.id}`)
		);

		// The empty site has its chip and its own empty state.
		await chip(page, /Empty test site/).click();
		await expect(page).toHaveURL(url => url.searchParams.get("level") === `site-${siteIdOf(SEED.sites.empty)}`);
		await expect(variables(page)).toContainText("No variables belong to this site");
		await expect(variables(page)).toContainText(
			"Add one with New variable, or save a question from a form with Save to library."
		);
		await expectAxeClean(page, "the empty site");

		await chip(page, /Fall Creek test site/).click();
		await expect.poll(() => shownLabels(page)).toEqual([SITE_SURFACE.label]);
		await expect(entryOf(page, SITE_SURFACE.label)).toContainText("Site · Fall Creek test site");

		// Every filter ran in the browser: one library request for the whole visit.
		await expectReads("listProjectLibraryVariables", before, 1);

		// A row opens its variable's page: this project's Age1, not the Universal one that shares the code.
		await chip(page, /^All/).click();
		await entryOf(page, PROJECT_AGE.label).getByRole("link", { name: PROJECT_AGE.label }).click();
		await expect(page).toHaveURL(projectPathUrl(`library/variables/${PROJECT_AGE.id}`));
		await expect(settingsOf(page).getByLabel(/^Data column/)).toHaveValue("Synthetic_Project_Age");
		await expect(settingsOf(page).getByRole("textbox", { name: /option 2/ })).toHaveValue("5 or older");
		await expectAxeClean(page, "a Project variable's page");
	});

	test("opens the page of the variable an older source address names, and only one this library lists", async ({
		page
	}) => {
		await page.goto(projectPath(`library?variable=${PROJECT_AGE.id}`));
		await expect(page).toHaveURL(projectPathUrl(`library/variables/${PROJECT_AGE.id}`));
		await expect(settingsOf(page).getByLabel(/^Data column/)).toHaveValue("Synthetic_Project_Age");

		// An identity this library does not list opens nothing, and the list is whole.
		await page.goto(projectPath(`library?variable=${SOME_ID}`));
		await expect(chip(page, /^All/)).toHaveAttribute("aria-pressed", "true");
		expect((await shownLabels(page)).length).toBe(universalCount() + 3);
	});

	test("keeps the level, group, format and search through a reload, and clears them", async ({ page }) => {
		await page.goto(projectPath("library"));
		await chip(page, /^Universal/).click();
		await page.getByRole("combobox", { name: "Group" }).selectOption({ label: "Target Child Details" });
		await page
			.getByRole("combobox", { name: "Answer format" })
			.selectOption({ label: "Allow single response only" });
		await page.getByRole("searchbox", { name: "Search variables" }).fill("age range");
		await expect(page).toHaveURL(
			url =>
				url.searchParams.get("level") === "universal" &&
				url.searchParams.get("group") === "target-child-details" &&
				url.searchParams.get("format") === "one" &&
				url.searchParams.get("q") === "age range"
		);
		const filtered = await shownLabels(page);
		expect(filtered).toContain(UNIVERSAL_AGE1);
		expect(filtered).not.toContain(PROJECT_AGE.label);

		await page.reload();
		await expect(chip(page, /^Universal/)).toHaveAttribute("aria-pressed", "true");
		await expect(page.getByRole("combobox", { name: "Group" })).toHaveValue("target-child-details");
		await expect(page.getByRole("combobox", { name: "Answer format" })).toHaveValue("one");
		await expect(page.getByRole("searchbox", { name: "Search variables" })).toHaveValue("age range");
		expect(await shownLabels(page)).toEqual(filtered);
		await expect(page.getByRole("status").filter({ hasText: "shown" })).toHaveText(
			new RegExp(`^${filtered.length} of \\d+ shown$`)
		);

		await page.getByRole("searchbox", { name: "Search variables" }).fill("no variable has this name");
		await expect(variables(page)).toContainText("No variables match these filters");
		await variables(page).getByRole("button", { name: "Clear filters" }).first().click();
		await expect(chip(page, /^All/)).toHaveAttribute("aria-pressed", "true");
		await expect(chip(page, /^All/)).toBeFocused();
		await expect(page).toHaveURL(url => url.search === "");
		// The search clears a moment after the address does, so wait for the whole list.
		await expect.poll(async () => (await shownLabels(page)).length).toBe(universalCount() + 3);
	});

	test("a link followed right after typing still opens, and Back returns to the search", async ({ page }) => {
		const search = page.getByRole("searchbox", { name: "Search variables" });
		const links = [
			{
				link: variables(page).getByRole("link", { name: UNIVERSAL_AGE1 }).locator("visible=true").first(),
				to: /\/library\/variables\/[0-9a-f-]{36}$/
			},
			{ link: projectTabs(page).getByRole("link", { name: "Forms", exact: true }), to: /\/forms$/ }
		];
		for (const { link, to } of links) {
			await page.goto(projectPath("library"));
			await hydrated(search);
			await chip(page, /^Universal/).click();
			await search.fill("age range");
			// At once: the search reaches the address 300 ms after typing stops, which must not cancel the link.
			await link.click();
			await expect(page).toHaveURL(url => to.test(url.pathname));
			await page.goBack();
			await expect(search).toHaveValue("age range");
			await expect(chip(page, /^Universal/)).toHaveAttribute("aria-pressed", "true");
			await expect(page).toHaveURL(url => url.search === "?level=universal&q=age+range");
			expect(await shownLabels(page)).toContain(UNIVERSAL_AGE1);
		}
	});

	test("opens a shared filtered address as it was shared", async ({ page }) => {
		await page.goto(projectPath("library?level=project&q=synthetic"));
		await expect(chip(page, /^Project/)).toHaveAttribute("aria-pressed", "true");
		expect(await shownLabels(page)).toEqual([PROJECT_AGE.label]);
		// An address naming another project's site, or nothing this page has, shows the whole list.
		await page.goto(projectPath(`library?level=site-${SOME_ID}&group=no-such-group&format=checkbox`));
		await expect(chip(page, /^All/)).toHaveAttribute("aria-pressed", "true");
		expect((await shownLabels(page)).length).toBe(universalCount() + 3);
	});

	test("goes to the Library with g then l", async ({ page }) => {
		await page.goto(projectPath("forms"));
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await page.keyboard.press("g");
		await page.keyboard.press("l");
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
	});

	test("has no organization Library tab, and its addresses refuse without reading the library", async ({ page }) => {
		await page.goto(orgPath());
		expect(await tabLabels(page, "organization")).toEqual(["Projects"]);

		const before = readsNow("listOrgLibraryVariables");
		for (const rest of ["library", ...ORG_PAGES.map(([path]) => path)]) {
			await page.goto(orgPath(rest));
			await expect(page.getByRole("main"), rest).toContainText(ORG_ONLY);
			await expect(page.getByRole("region", { name: "Variables" }), rest).toHaveCount(0);
		}
		await expectReads("listOrgLibraryVariables", before, 0);
	});

	test("keeps the page from scrolling sideways at 768 px with nine tabs", async ({ page }) => {
		await page.setViewportSize({ width: 768, height: 1024 });
		await page.goto(projectPath("library"));
		await expect(projectTabs(page).getByRole("link", { name: "Library" })).toBeInViewport();
		const sideways = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(sideways).toBeLessThanOrEqual(0);
	});

	test("the project page passes the honesty scan and axe", async ({ page }, testInfo) => {
		await scanRoute(page, testInfo, projectPath("library?level=project"), {
			name: "library-project",
			workspace: true
		});
	});
});

test.describe("a viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("reads the project library but cannot add or change a variable", async ({ page }) => {
		const before = readsNow("listProjectLibraryVariables");
		await page.goto(projectPath("library"));
		await expect(entryOf(page, PROJECT_AGE.label)).toBeVisible();
		await expect(entryOf(page, SITE_SURFACE.label)).toBeVisible();
		await expect(
			page.getByRole("main").getByRole("button", { name: /\b(new variable|add|edit|delete|save|templates?)\b/i })
		).toHaveCount(0);
		// The Form templates tab is for everyone who reads the library; nothing that adds is offered.
		await expect(
			page.getByRole("main").getByRole("link", { name: /\b(new variable|new template)\b/i })
		).toHaveCount(0);
		await expectReads("listProjectLibraryVariables", before, 1);

		for (const [rest, note] of PROJECT_PAGES) {
			await page.goto(projectPath(rest));
			await expect(page.getByRole("main"), rest).toContainText(note);
		}
		expect(await tabLabels(page, "project")).toContain("Library");

		await page.goto(projectPath("library/variables/new"));
		await expect(page.getByRole("main")).toContainText(MANAGERS_ONLY);
		await expect(page.getByRole("main")).not.toContainText(LATER.newVariable);
	});
});

test.describe("an observer", () => {
	test.use({ storageState: authFile("observer") });

	test("is sent to the collect page, and the library is not read", async ({ page }) => {
		const before = readsNow("listProjectLibraryVariables");
		await page.goto(projectPath("library"));
		await expect(page).toHaveURL(url => url.pathname === orgPath("collect"));
		await expect(page.getByRole("region", { name: "Variables" })).toHaveCount(0);
		await expectReads("listProjectLibraryVariables", before, 0);
	});
});

test.describe("an owner whose library read fails", () => {
	test.use({ storageState: authFile("other-owner") });

	test("is told it could not load, with Try again, and sees the list once it loads", async ({ page }) => {
		const other = otherOrgId();
		// A row the API cannot send (no label) fails the whole read for this organization only.
		putVariables([
			{
				id: BROKEN,
				level: "organization",
				organizationId: other,
				code: "Broken1",
				group: "Synthetic Conditions",
				section: "Record",
				settings: { exportColumn: "Broken", kind: "text", source: SOURCE }
			}
		]);
		try {
			await page.goto(`/o/${SEED.otherOrgSlug}/library`);
			await expect(page.getByRole("heading", { level: 1 })).toHaveText("Library");
			await expect(page.getByRole("main")).toContainText("Couldn't load the library.");
			await expect(page.getByRole("region", { name: "Variables" })).toHaveCount(0);
			await expect(page.getByRole("main")).not.toContainText("No variables");
			await expectAxeClean(page, "the failed read");
		} finally {
			removeVariables([BROKEN]);
		}

		await page.getByRole("button", { name: "Try again" }).click();
		await expect(variables(page)).toBeVisible();
		await expect(chip(page, /^Universal/)).toHaveAccessibleName(`Universal ${universalCount()} variables`);
		await chip(page, /^Organization/).click();
		await expect(variables(page)).toContainText("This organization has no variables of its own");
	});
});
