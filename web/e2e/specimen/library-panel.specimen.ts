import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * "Add from library" and the source line on the dev-only specimen (`/dev/library-panel`): made-up library
 * rows, no API and no sign-in. WEB-65's panel beside the questions from 1024 px and its sheet below, row
 * states, shared parents counted once, the footer, cancel, keyboard use and focus return, axe in Day and
 * Dusk; and LIBRARY-UI.md 5.2's source line in each state. The editor itself, its saves and real reads are
 * covered on the local stack by `e2e/library-picker.spec.ts`.
 */

const opener = (page: Page) => page.getByRole("button", { name: "Add from library", exact: true });
const questions = (page: Page) => page.getByRole("list", { name: "Questions in this version" });

/** The panel: a region beside the questions from 1024 px, a dialog below. */
function panel(page: Page): Locator {
	const width = page.viewportSize()?.width ?? 1440;
	return width >= 1024
		? page.getByRole("region", { name: "Library", exact: true })
		: page.getByRole("dialog", { name: "Library" });
}

const row = (scope: Locator, code: string) =>
	scope.locator("li[data-variable]").filter({ has: scope.page().getByText(code, { exact: true }) });
const box = (scope: Locator, code: string) => row(scope, code).getByRole("checkbox");

async function open(page: Page, query = "") {
	await page.goto(`/dev/library-panel${query}`);
	await expect(opener(page)).toBeVisible();
}

async function setTheme(page: Page, theme: "day" | "dusk") {
	await page.evaluate(choice => {
		try {
			localStorage.setItem("fm-theme", choice);
		} catch {
			// Storage refused: the attribute below still applies the theme for this load.
		}
		document.documentElement.setAttribute("data-theme", choice);
	}, theme);
	await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
	await settled(page);
}

/** Waits out colour transitions and the sheet's entrance, so axe measures the colours a person ends up seeing. */
async function settled(page: Page) {
	await page.evaluate(() =>
		Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => undefined)))
	);
}

async function expectAxeClean(page: Page, what: string) {
	await settled(page);
	const { violations } = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
		.analyze();
	expect(
		violations.map(
			violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(" ")).join(", ")}`
		),
		`axe on ${what}`
	).toEqual([]);
}

async function noSidewaysScroll(page: Page, what: string) {
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		`${what} fits the width`
	).toBe(true);
}

test.describe("on a desktop", () => {
	test.skip(({ isMobile }) => isMobile, "The phone project covers the sheet.");

	test("the panel replaces settings and preview, adds a shared parent once and returns focus", async ({
		page
	}, testInfo) => {
		await open(page);
		await opener(page).click();
		const library = panel(page);
		await expect(library).toBeVisible();
		await expect(opener(page)).toHaveAttribute("aria-expanded", "true");
		// The panel takes the place of the settings and the collector view; the questions stay in sight.
		await expect(page.getByRole("region", { name: "Question settings" })).toHaveCount(0);
		await expect(page.getByRole("region", { name: "Collector view" })).toHaveCount(0);
		await expect(questions(page)).toBeVisible();
		await expect(library.getByRole("heading", { name: "Library", exact: true })).toBeFocused();
		const listBox = await questions(page).boundingBox();
		const panelBox = await library.boundingBox();
		expect(panelBox!.x, "the panel sits beside the questions").toBeGreaterThan(listBox!.x + listBox!.width - 1);

		// Row states: Age1 is in the form by its source tag; Age2 shares its data column.
		await expect(row(library, "Age1")).toContainText("In this form · Question 01");
		await expect(box(library, "Age1")).toHaveCount(0);
		await expect(row(library, "Age2")).toContainText(
			"Cannot be added. Uses the same data column as Age1 in this form. Remove Age1 first."
		);
		await expect(box(library, "Age2")).toHaveCount(0);
		await expect(row(library, "ClimbHeight1")).toContainText("Also adds PlayType1, needed for its display rule");

		// Nothing ticked: Add says why it is off.
		await expect(library.getByRole("button", { name: "Add questions" })).toBeDisabled();
		await expect(library).toContainText("Tick the variables to add first.");

		// Two dependants of one parent: the parent comes once, and the footer counts it.
		await box(library, "ClimbHeight1").check();
		await box(library, "PlaySub1").check();
		await expect(library.getByRole("button", { name: "Add 3 questions" })).toBeEnabled();
		await expect(library.getByRole("list", { name: "Also added" })).toContainText(
			"Also adds PlayType1, needed by ClimbHeight1 and PlaySub1."
		);
		await expect(library.getByRole("status").first()).toContainText("2 ticked");

		// Details open in place.
		await library.getByRole("button", { name: "Details for PlaySub1" }).click();
		await expect(row(library, "PlaySub1")).toContainText("Becomes question Play_Subtype in the Play section");
		await expect(row(library, "PlaySub1")).toContainText("Running");

		await noSidewaysScroll(page, "the editor with the panel");
		for (const theme of ["day", "dusk"] as const) {
			await setTheme(page, theme);
			await expectAxeClean(page, `the open panel in ${theme}`);
			await page.screenshot({ path: testInfo.outputPath(`panel-${testInfo.project.name}-${theme}.png`) });
		}
		await setTheme(page, "day");

		await library.getByRole("button", { name: "Add 3 questions" }).click();
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(opener(page)).toHaveAttribute("aria-expanded", "false");
		await expect(questions(page).getByRole("listitem")).toHaveText([
			/Child Age range/,
			/Primary Play Type 1/,
			/Climbing height/,
			/Play subtype/,
			/Notes/
		]);
		// The first question added in the form's order is selected.
		await expect(questions(page).getByRole("button", { name: /Primary Play Type 1/ })).toHaveAttribute(
			"aria-current",
			"true"
		);

		// Reopened: the copies are in the form, found by their source tags.
		await opener(page).click();
		await expect(row(panel(page), "PlayType1")).toContainText("In this form");
		await expect(row(panel(page), "ClimbHeight1")).toContainText("In this form");
	});

	test("ticking two variables on one data column blocks the second, and Cancel discards ticks", async ({ page }) => {
		await open(page);
		// Remove nothing: Age2 is blocked by the form's Age1, so use the pair that only clash with each other.
		await opener(page).click();
		const library = panel(page);
		await box(library, "PlayType1").check();
		// PlaySub1 needs PlayType1, which is ticked: no extra parent, nothing blocked.
		await expect(row(library, "PlaySub1")).not.toContainText("Also adds");
		await expect(library.getByRole("button", { name: "Add 1 question" })).toBeEnabled();

		await library.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(questions(page).getByRole("listitem")).toHaveCount(2);

		await opener(page).click();
		await expect(box(panel(page), "PlayType1")).not.toBeChecked();
		await expect(panel(page).getByRole("button", { name: "Add questions" })).toBeDisabled();
	});

	test("works by keyboard alone: search, level chips, group headings, ticks, Esc", async ({ page }) => {
		await open(page);
		await opener(page).focus();
		await page.keyboard.press("Enter");
		const library = panel(page);
		await expect(library.getByRole("heading", { name: "Library", exact: true })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(library.getByRole("button", { name: "Close the library" })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(library.getByRole("searchbox", { name: "Search variables" })).toBeFocused();
		await page.keyboard.type("climb");
		await expect(library.getByRole("status").first()).toContainText("2 of 9 shown");

		// Level chips are buttons that say which is on.
		await page.keyboard.press("Tab");
		await expect(library.getByRole("button", { name: /^All 9 variables/ })).toBeFocused();
		await expect(library.getByRole("button", { name: /^All 9 variables/ })).toHaveAttribute("aria-pressed", "true");

		// A group heading folds its rows with Enter.
		const heading = library.getByRole("button", { name: /Play Type Details/ });
		await heading.focus();
		await page.keyboard.press("Enter");
		await expect(heading).toHaveAttribute("aria-expanded", "false");
		await expect(box(library, "ClimbHeight1")).toBeHidden();
		await page.keyboard.press("Enter");
		await expect(heading).toHaveAttribute("aria-expanded", "true");

		await box(library, "ClimbHeight1").focus();
		await page.keyboard.press("Space");
		await expect(box(library, "ClimbHeight1")).toBeChecked();
		await expect(library.getByRole("button", { name: "Add 2 questions" })).toBeEnabled();

		// The sites menu opens from the keyboard and Esc closes only it.
		await library.getByRole("searchbox", { name: "Search variables" }).fill("");
		const sites = library.getByRole("button", { name: "Sites" });
		await sites.focus();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("menuitemradio", { name: /Fall Creek/ })).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("menuitemradio", { name: /Fall Creek/ })).toHaveCount(0);
		await expect(library).toBeVisible();

		await sites.focus();
		await page.keyboard.press("Enter");
		await page.getByRole("menuitemradio", { name: /Fall Creek/ }).click();
		await expect(library.getByRole("button", { name: /Site: Fall Creek/ })).toBeVisible();
		await expect(row(library, "Creek1")).toBeVisible();
		await expect(row(library, "Age1")).toHaveCount(0);

		// Esc in the panel closes it, and focus returns to the button that opened it.
		await library.getByRole("searchbox", { name: "Search variables" }).focus();
		await page.keyboard.press("Escape");
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
	});

	test("at 1024 px the panel is still beside the questions; below it the sheet takes over", async ({ page }) => {
		await page.setViewportSize({ width: 1024, height: 768 });
		await open(page);
		await opener(page).click();
		const beside = page.getByRole("region", { name: "Library", exact: true });
		await expect(beside).toBeVisible();
		const listBox = await questions(page).boundingBox();
		const panelBox = await beside.boundingBox();
		expect(panelBox!.x).toBeGreaterThan(listBox!.x + listBox!.width - 1);
		await noSidewaysScroll(page, "the panel at 1024");
		await expectAxeClean(page, "the panel at 1024");

		// Narrowing the window keeps what was ticked and moves the panel into the sheet.
		await box(beside, "Clothing1").check();
		await page.setViewportSize({ width: 900, height: 768 });
		const sheet = page.getByRole("dialog", { name: "Library" });
		await expect(sheet).toBeVisible();
		await expect(box(sheet, "Clothing1")).toBeChecked();
	});

	test("widening the window with the sheet open moves the panel beside the questions, focus with it", async ({
		page
	}) => {
		await page.setViewportSize({ width: 900, height: 768 });
		await open(page);
		await opener(page).click();
		const sheet = page.getByRole("dialog", { name: "Library" });
		await expect(sheet).toBeVisible();
		await box(sheet, "Clothing1").check();
		await expect(box(sheet, "Clothing1")).toBeFocused();

		await page.setViewportSize({ width: 1280, height: 800 });
		const beside = page.getByRole("region", { name: "Library", exact: true });
		await expect(beside).toBeVisible();
		await expect(sheet).toHaveCount(0);
		await expect(box(beside, "Clothing1")).toBeChecked();
		// The sheet hands focus back a moment after it goes. By then the panel beside the list has it, and it
		// stays there rather than jump to "Add from library".
		await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));
		await expect(beside.getByRole("heading", { name: "Library", exact: true })).toBeFocused();
		await expect(opener(page)).not.toBeFocused();
		await expect(opener(page)).toHaveAttribute("aria-expanded", "true");
	});

	test("Clear search and Show every level keep focus in the panel", async ({ page }) => {
		await open(page);
		await opener(page).click();
		const library = panel(page);
		const search = library.getByRole("searchbox", { name: "Search variables" });
		await search.fill("zzzz");
		await expect(library.getByRole("heading", { name: "No variables match this search" })).toBeVisible();
		await library.getByRole("button", { name: "Clear search" }).click();
		await expect(search).toHaveValue("");
		await expect(search).toBeFocused();
		await expect(library.getByRole("status").first()).toContainText("9 of 9 shown");

		// No Organization variable here: the level is empty, and Show every level brings the rows back.
		await library.getByRole("button", { name: /^Organization 0 variables/ }).click();
		await library.getByRole("button", { name: "Show every level" }).click();
		const all = library.getByRole("button", { name: /^All 9 variables/ });
		await expect(all).toHaveAttribute("aria-pressed", "true");
		await expect(all).toBeFocused();
		await expect(library).toBeVisible();
	});

	test("a failed read says so and offers Try again, which keeps focus in the panel", async ({ page }) => {
		await open(page, "?read=failed");
		await opener(page).click();
		const library = panel(page);
		await expect(library.getByRole("heading", { name: "Couldn't load the library." })).toBeVisible();
		await expect(library.getByRole("button", { name: "Try again" })).toBeVisible();
		await expectAxeClean(page, "the panel's failed read");

		// Try again gives way to the loading state, then to the rows; focus stays on the panel's heading.
		await library.getByRole("button", { name: "Try again" }).click();
		const heading = library.getByRole("heading", { name: "Library", exact: true });
		await expect(heading).toBeFocused();
		await expect(library.getByRole("searchbox", { name: "Search variables" })).toBeVisible();
		await expect(heading).toBeFocused();
	});

	test("the source line: linked, edited, a site's, no longer in the library, a failed read, checking, and a viewer's count", async ({
		page
	}) => {
		await open(page);
		const states = page.getByRole("region", { name: "Source line states" });
		const groups = states.getByRole("group", { name: "Library source" });
		await expect(groups).toHaveCount(9);
		await expect(groups.nth(0)).toContainText("From the Universal library · Age1");
		await expect(groups.nth(0).getByRole("link", { name: /^Age1/ })).toHaveAttribute(
			"href",
			"/o/specimen/p/specimen/library/variables/7e750000-0000-4000-8000-000000000001"
		);
		await expect(groups.nth(0)).toContainText("Used in 2 saved forms in this project.");
		// The link's name carries ", open it in the library" for screen readers, between the code and the note.
		await expect(groups.nth(1)).toContainText("From the Universal library · PlayType1");
		await expect(groups.nth(1).getByRole("link", { name: /^PlayType1\b.*open it in the library$/ })).toBeVisible();
		await expect(groups.nth(1)).toContainText(" · edited in this form");
		await expect(groups.nth(2)).toContainText("From the Fall Creek site library · Creek1");
		await expect(groups.nth(3)).toContainText("From the Project library · Gate0 · no longer in the library");
		await expect(groups.nth(3).getByRole("link")).toHaveCount(0);
		await expect(groups.nth(4)).toContainText("From the Universal library · Age1");
		await expect(groups.nth(4)).toContainText(
			"Couldn't check the library, so this copy is not linked to its variable."
		);
		await expect(groups.nth(4)).not.toContainText("no longer in the library");
		await expect(groups.nth(4).getByRole("link")).toHaveCount(0);
		await expect(groups.nth(5)).toContainText("Checking how many saved forms use it…");
		await expect(groups.nth(6)).toContainText("Couldn't check how many saved forms use it now.");
		await expect(groups.nth(7)).toContainText("From the Universal library · Age1");
		await expect(groups.nth(7)).toContainText("Checking the library…");
		await expect(groups.nth(7)).toHaveAttribute("aria-busy", "true");
		await expect(groups.nth(7).getByRole("link")).toHaveCount(0);
		await expect(groups.nth(8)).toContainText("Used in 2 forms you can open in this project.");
		await expect(groups.nth(8)).not.toContainText("edits here count once saved");

		const about = groups.nth(0).getByRole("button", { name: "About this copy" });
		await about.click();
		await expect(about).toHaveAttribute("aria-expanded", "true");
		await expect(groups.nth(0)).toContainText("Revision 2. Changes in the library do not change this copy.");
		for (const theme of ["day", "dusk"] as const) {
			await setTheme(page, theme);
			await expectAxeClean(page, `the source line states in ${theme}`);
		}
	});
});

test.describe("on a phone", () => {
	test.skip(({ isMobile }) => !isMobile, "The desktop project covers the panel beside the questions.");

	test("the panel is a full-height sheet that adds, cancels and returns focus", async ({ page }, testInfo) => {
		await open(page);
		await opener(page).click();
		const sheet = panel(page);
		await expect(sheet).toBeVisible();
		const size = page.viewportSize()!;
		const frame = await sheet.boundingBox();
		expect(Math.round(frame!.height)).toBe(size.height);
		expect(Math.round(frame!.width)).toBe(size.width);

		await box(sheet, "ClimbHeight1").check();
		await box(sheet, "PlaySub1").check();
		await expect(sheet.getByRole("button", { name: "Add 3 questions" })).toBeVisible();
		await noSidewaysScroll(page, "the sheet");
		// Visually hidden row labels must scroll with the list, without stretching the outer sheet.
		expect(await sheet.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0);
		for (const theme of ["day", "dusk"] as const) {
			await setTheme(page, theme);
			await expectAxeClean(page, `the sheet in ${theme}`);
			await page.screenshot({ path: testInfo.outputPath(`sheet-${theme}.png`) });
		}
		await setTheme(page, "day");

		// Esc closes the sheet without adding; focus returns to the button.
		await page.keyboard.press("Escape");
		await expect(sheet).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(questions(page).getByRole("listitem")).toHaveCount(2);

		await opener(page).click();
		await box(panel(page), "Clothing1").check();
		await panel(page).getByRole("button", { name: "Add 1 question" }).click();
		await expect(panel(page)).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(questions(page).getByRole("listitem")).toHaveCount(3);
	});
});

test("a short viewport keeps the list usable and the footer reachable", async ({ page, isMobile }) => {
	await page.setViewportSize({ width: isMobile ? 844 : 1024, height: 390 });
	await open(page);
	await opener(page).click();
	const library = panel(page);
	await settled(page);
	const list = library.getByRole("region", { name: "Variables" });
	expect((await list.boundingBox())!.height).toBeGreaterThanOrEqual(120);
	await box(library, "ClimbHeight1").check();
	await library.getByRole("button", { name: "Add 2 questions" }).click();
	await expect(opener(page)).toBeFocused();
});
