import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * The variable editor and "Save to library" on the dev-only specimen (`/dev/variable-editor`): made-up library
 * rows, no API and no sign-in, so every answer the library can give is seen, including ones the local stack cannot
 * produce on demand. Each save
 * gets the answer `?answer=` names. Covers the checks before sending, a stale save that keeps the edits, a
 * refusal that names what it would break, a taken code beside the code, a lost call, Discard, the parent a saved
 * question may bring, and a create whose reply was lost, with keyboard use and axe in Day and Dusk. When the
 * library can save, the same components are covered on the local stack.
 */

const newEditor = (page: Page) => page.getByRole("region", { name: "New variable", exact: true });
const savedEditor = (page: Page) => page.getByRole("region", { name: "Settings", exact: true });
const draftList = (page: Page) => page.getByRole("list", { name: "Questions in this draft" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Save to library" });

async function open(page: Page, answer = "saved") {
	await page.goto(`/dev/variable-editor?answer=${answer}`);
	await expect(newEditor(page)).toBeVisible();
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

async function fillNew(editor: Locator, code: string) {
	await editor.getByLabel("Code", { exact: true }).fill(code);
	await editor.getByLabel(/^Group/).fill("Site specifics");
	await editor.getByLabel("Question Text", { exact: true }).fill("Bench condition");
	await editor.getByLabel(/^Data column/).fill("Bench_Condition");
}

test("a new variable is checked before sending, then saved", async ({ page }) => {
	await open(page);
	const editor = newEditor(page);
	await editor.getByRole("button", { name: "Save variable" }).click();
	await expect(editor).toContainText("Enter a code, such as Age1.");
	await expect(editor).toContainText("Choose a group or type a new one.");
	await expect(editor).toContainText("Enter the question as observers read it.");
	await expect(editor).toContainText("Enter the data column the answers go to.");
	await expect(editor.getByLabel("Code", { exact: true })).toBeFocused();
	await editor.getByLabel("Code", { exact: true }).fill("1Bench");
	await editor.getByRole("button", { name: "Save variable" }).click();
	await expect(editor).toContainText("Start with a letter");
	await fillNew(editor, "Gate1");
	await editor.getByRole("button", { name: "Save variable" }).click();
	await expect(editor).toContainText("This library already has a variable with the code Gate1.");

	await fillNew(editor, "Bench2");
	await expect(editor.getByRole("status").filter({ hasText: "Unsaved changes" })).toBeVisible();
	await editor.getByRole("button", { name: "Save variable" }).click();
	// A code typed while the save is on its way is not the one saved, and is not shown as if it were.
	await editor.getByLabel("Code", { exact: true }).fill("Bench9");
	// The toast, and the copy Radix reads out for it.
	await expect.poll(() => page.getByText("Bench2 is saved").filter({ visible: true }).count()).toBeGreaterThan(0);
	await expect(editor.getByRole("status").filter({ hasText: "All changes saved" })).toBeVisible();
	// Saved once, it is the variable it now is: its code is fixed and the next save replaces it.
	await expect(editor.getByLabel("Code", { exact: true })).toHaveCount(0);
	await expect(editor.getByText("Bench2", { exact: true })).toBeVisible();
	await expect(editor).not.toContainText("Bench9");
	await expect(editor.getByRole("button", { name: "Save changes" })).toBeVisible();
});

test("a display rule names variables by code and wording, on this level or higher, never by identity", async ({
	page
}) => {
	await open(page);
	const editor = newEditor(page);
	await editor.getByLabel("Show this question").selectOption("conditions");
	const variable = editor.getByLabel("Variable", { exact: true });
	const choices = await variable.locator("option").allInnerTexts();
	expect(choices.some(choice => choice.startsWith("PlayType1 · "))).toBe(true);
	expect(
		choices.some(choice => choice.startsWith("Gate1 · ")),
		"a Project variable may name its own level"
	).toBe(true);
	expect(
		choices.some(choice => choice.startsWith("Creek1 · ")),
		"but not a site's"
	).toBe(false);
	expect(choices.join("\n")).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
	await expect(editor).not.toContainText("earlier in this form");
});

test("wording typed while a save is on its way stays, and shows as unsaved", async ({ page }) => {
	await open(page);
	const editor = savedEditor(page);
	const wording = editor.getByLabel("Question Text", { exact: true });
	await wording.fill("Main gate open at noon");
	await editor.getByRole("button", { name: "Save changes" }).click();
	await wording.fill("Main gate open at noon, east side");
	await expect(page.getByText("Gate1 is saved").filter({ visible: true }).first()).toBeVisible();
	await expect(wording).toHaveValue("Main gate open at noon, east side");
	await expect(editor.getByRole("status").filter({ hasText: "Unsaved changes" })).toBeVisible();
});

test("a stale save keeps the edits and offers a reload; Discard puts the saved settings back", async ({ page }) => {
	await open(page, "stale");
	const editor = savedEditor(page);
	const wording = editor.getByLabel("Question Text", { exact: true });
	await wording.fill("Main gate open today");
	await editor.getByRole("button", { name: "Save changes" }).click();
	await expect(editor).toContainText(
		"Nothing was saved. This variable changed since you opened it. Reload to see the latest. Your edits stay here until you reload."
	);
	await expect(wording).toHaveValue("Main gate open today");
	await expect(editor.getByRole("button", { name: "Reload" })).toBeVisible();
	await expectAxeClean(page, "a stale save");
	await editor.getByRole("button", { name: "Discard changes" }).click();
	await expect(wording).toHaveValue("Main gate open");
	await expect(editor.getByRole("button", { name: "Discard changes" })).toHaveCount(0);
});

test("a save that would break another variable names it; a taken code is said beside the code", async ({ page }) => {
	await open(page, "conflict");
	const editor = savedEditor(page);
	await editor.getByLabel("Question Text", { exact: true }).fill("Main gate");
	await editor.getByRole("button", { name: "Save changes" }).click();
	await expect(editor).toContainText(
		"Nothing was saved. This change would break what other variables or templates need."
	);
	await expect(editor).toContainText("ClimbHeight1");
	await expect(editor.getByLabel("Question Text", { exact: true })).toHaveValue("Main gate");

	await open(page, "code-taken");
	await fillNew(newEditor(page), "Bench3");
	await newEditor(page).getByRole("button", { name: "Save variable" }).click();
	await expect(newEditor(page).getByLabel("Code", { exact: true })).toHaveAccessibleDescription(
		/This library already has a variable with the code Bench3\./
	);
});

test("a save whose call was lost keeps the wording and does not claim it saved or failed", async ({ page }) => {
	await open(page, "lost");
	const editor = savedEditor(page);
	await editor.getByLabel("Question Text", { exact: true }).fill("Main gate left open");
	await editor.getByRole("button", { name: "Save changes" }).click();
	await expect(editor).toContainText("could not confirm the save. Your wording is still here.");
	await expect(editor).not.toContainText("Nothing was saved.");
	await expect(editor.getByLabel("Question Text", { exact: true })).toHaveValue("Main gate left open");
});

test("save to library brings the one parent a rule needs, by keyboard, and tags both questions", async ({ page }) => {
	await open(page);
	const opener = draftList(page).getByRole("button", { name: "Save “Who uses the bench” to library" });
	await opener.focus();
	await page.keyboard.press("Enter");
	await expect(dialog(page)).toBeVisible();
	await expect(
		dialog(page).getByRole("checkbox", { name: "Also save Bench in use, which this question's display rule needs" })
	).toBeChecked();
	await expect(dialog(page)).toContainText("bench_who");
	await expectAxeClean(page, "the save to library dialog");
	await page.keyboard.press("Escape");
	await expect(dialog(page)).toHaveCount(0);
	await expect(opener).toBeFocused();

	await opener.click();
	await dialog(page)
		.getByLabel(/^Group/)
		.fill("Site specifics");
	await dialog(page).getByRole("button", { name: "Save to library" }).click();
	await expect(dialog(page)).toHaveCount(0);
	const rows = draftList(page).getByRole("listitem");
	await expect(rows.filter({ hasText: "Who uses the bench" })).toContainText("From the Project library · bench_who");
	await expect(rows.filter({ hasText: "Bench in use" })).toContainText("From the Project library · bench_use");
});

test("a create whose reply was lost shows what the library has now, and nothing is adopted unless chosen", async ({
	page
}) => {
	await open(page, "unconfirmed");
	await draftList(page).getByRole("button", { name: "Save “Running detail” to library" }).click();
	await dialog(page)
		.getByLabel(/^Group/)
		.fill("Play details");
	await dialog(page).getByRole("button", { name: "Save to library" }).click();
	await expect(dialog(page)).toContainText("did not confirm the save. Check the library below before you try again.");
	// The modal hides the page from the accessibility tree while it is open, so the row is found by its markup.
	const row = page.locator('ul[aria-label="Questions in this draft"] > li').filter({ hasText: "Running detail" });
	await expect(row).toContainText("Not in a library");
	await dialog(page).getByRole("button", { name: "Use running_detail for this question" }).click();
	await expect(row).toContainText("From the Project library · running_detail");
});

test("a create call that never came back reads the library too, and adopts nothing unless chosen", async ({ page }) => {
	await open(page, "lost");
	await draftList(page).getByRole("button", { name: "Save “Running detail” to library" }).click();
	await dialog(page)
		.getByLabel(/^Group/)
		.fill("Play details");
	await dialog(page).getByRole("button", { name: "Save to library" }).click();
	await expect(dialog(page)).toContainText("did not confirm the save. Check the library below before you try again.");
	await expect(dialog(page).getByRole("button", { name: "Use running_detail for this question" })).toBeVisible();
	await expect(dialog(page)).not.toContainText("Save again when you are connected");
});

test("the editor and the dialog fit and pass axe at each width in Day and Dusk", async ({ page }) => {
	test.setTimeout(180_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	const sizes =
		page.viewportSize()!.width < 1024
			? [page.viewportSize()!]
			: [page.viewportSize()!, { width: 1024, height: 768 }];
	await open(page);
	for (const size of sizes) {
		await page.setViewportSize(size);
		for (const theme of ["day", "dusk"] as const) {
			await setTheme(page, theme);
			const where = `${size.width} px in ${theme}`;
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
				`${where}: no sideways scroll`
			).toBe(true);
			await expectAxeClean(page, `the editors at ${where}`);
			await draftList(page).getByRole("button", { name: "Save “Bench in use” to library" }).click();
			await expect(dialog(page)).toBeVisible();
			await expectAxeClean(page, `the dialog at ${where}`);
			await page.keyboard.press("Escape");
		}
	}
});
