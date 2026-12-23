import { expect, type Page, test } from "@playwright/test";

import type { RawDefinition, RawQuestion } from "../src/features/forms/raw";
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
	type SyntheticVariable
} from "./support/library";
import { manifest, orgPath, projectPath, SEED } from "./support/manifest";

/**
 * Plans WEB-63 and WEB-66: adding and changing library variables through the library's create and replace
 * (LIBRARY-UI.md 4.3 and 5.3, contract "Endpoints"). Local stack only, on an API with PR #75's routes and migrations.
 *
 * Every variable this file adds is in the group "Synthetic authoring" and is removed after the run, as are the
 * synthetic rows it writes straight into the local database for the edit cases. The draft Save to library starts
 * from is a form of its own; forms cannot be deleted, so each run makes a new one.
 */

const GROUP = "Synthetic authoring";
const SOURCE = "Synthetic local acceptance row";
const id = (n: number) => `7e640000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const EDITED = { id: id(1), code: "SynthEdit1", label: "Synthetic gate open" };
const STALE = { id: id(2), code: "SynthStale2", label: "Synthetic bench in use" };
const PARENT = { id: id(3), code: "SynthAuthParent1", label: "Synthetic authoring parent" };
const CHILD = { id: id(4), code: "SynthAuthChild1", label: "Synthetic authoring child" };
const OVER = { id: id(5), code: "SynthOver5", label: "Synthetic shade over the bench" };
const run = Date.now().toString(36).slice(-5);

function syntheticRows(): SyntheticVariable[] {
	const { organizationId, projectId } = manifest();
	const project = { level: "project" as const, organizationId, projectId, group: GROUP, section: "Setting" as const };
	const text = (label: string, column: string, more: Record<string, unknown> = {}) => ({
		label,
		exportColumn: column,
		kind: "text",
		maxLength: 200,
		source: SOURCE,
		...more
	});
	return [
		{ ...project, id: EDITED.id, code: EDITED.code, settings: text(EDITED.label, "Synthetic_Edit_1") },
		{ ...project, id: STALE.id, code: STALE.code, settings: text(STALE.label, "Synthetic_Stale_2") },
		{ ...project, id: OVER.id, code: OVER.code, settings: text(OVER.label, "Synthetic_Over_5") },
		{
			...project,
			id: PARENT.id,
			code: PARENT.code,
			settings: {
				label: PARENT.label,
				exportColumn: "Synthetic_Auth_Parent",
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
			settings: text(CHILD.label, "Synthetic_Auth_Child", {
				dependsOn: { kind: "equals", question: PARENT.id, option: "yes" }
			})
		}
	];
}

/** Every variable in this file's group, children first so a parent is never left needed. */
function removeAuthored(): void {
	const rows = sql(
		`SELECT id FROM fieldmaps.library_variables WHERE group_name = '${GROUP}' AND level <> 'universal'`
	).map(([value]) => checkedUuid(value ?? ""));
	removeVariables(rows);
}

function variableByCode(code: string): { id: string; level: string; settings: Record<string, unknown> } | null {
	const [[found, level, settings] = []] = sql(
		`SELECT id, level, settings::text FROM fieldmaps.library_variables
		WHERE group_name = '${GROUP}' AND code = '${code.replace(/'/g, "''")}'`
	);
	return found ? { id: found, level: level ?? "", settings: JSON.parse(settings ?? "{}") } : null;
}

test.beforeAll(() => {
	removeAuthored();
	putVariables(syntheticRows());
});
test.afterAll(removeAuthored);

const main = (page: Page) => page.getByRole("main");
const settings = (page: Page) => page.getByRole("region", { name: "Settings" });
const editor = (page: Page) => page.getByRole("region", { name: "New variable" });
const projectVariable = (variableId: string) => projectPath(`library/variables/${variableId}`);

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

/** Fills a new variable's own fields; the level was chosen on the step before. */
async function fillNew(page: Page, code: string, label: string) {
	await editor(page).getByLabel("Code", { exact: true }).fill(code);
	await editor(page)
		.getByLabel(/^Group/)
		.fill(GROUP);
	await editor(page).getByLabel("Question Text", { exact: true }).fill(label);
	await editor(page)
		.getByLabel(/^Data column/)
		.fill(`Synthetic_${code}`);
}

test.describe("a project manager who is not an owner or admin", () => {
	test.use({ storageState: authFile("manager") });

	test("adds a Project variable from the Library: level first, then its settings, then its own page", async ({
		page
	}) => {
		const code = `SynthNew${run}`;
		await page.goto(projectPath("library?level=project"));
		await main(page).getByRole("link", { name: "New variable" }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library/variables/new"));
		const levels = main(page).getByRole("radiogroup", { name: "Which library the variable belongs to" });
		await expect(levels.getByRole("radio", { name: /^Project/ })).toBeChecked();
		await expect(levels.getByRole("radio", { name: /^Organization/ })).toHaveCount(0);
		await expect(levels.getByRole("radio", { name: new RegExp(SEED.siteNames.fallCreek) })).toBeVisible();
		await expectAxeClean(page, "New variable's level step");
		await main(page).getByRole("button", { name: "Continue" }).click();

		// Checked before sending: nothing goes out while the code or the wording is missing.
		await editor(page).getByRole("button", { name: "Save variable" }).click();
		await expect(editor(page)).toContainText("Enter a code, such as Age1.");
		await expect(editor(page).getByLabel("Code", { exact: true })).toBeFocused();
		await fillNew(page, code, "Synthetic new bench count");
		await expectAxeClean(page, "New variable's settings");
		await editor(page).getByRole("button", { name: "Save variable" }).click();

		await expect(page).toHaveURL(url => /\/library\/variables\/[0-9a-f-]{36}$/.test(url.pathname));
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic new bench count");
		await expect(settings(page).getByRole("button", { name: "Save changes" })).toBeVisible();
		const created = variableByCode(code);
		expect(created?.level).toBe("project");
		expect(created?.settings.exportColumn).toBe(`Synthetic_${code}`);
		expect(new URL(page.url()).pathname).toBe(projectVariable(created?.id ?? ""));
	});

	test("adds a Site variable for one of the project's sites", async ({ page }) => {
		const code = `SynthSite${run}`;
		const siteId = siteIdOf(SEED.sites.fallCreek);
		await page.goto(projectPath(`library/variables/new?level=site-${siteId}`));
		await expect(main(page).getByRole("radio", { name: new RegExp(SEED.siteNames.fallCreek) })).toBeChecked();
		await main(page).getByRole("button", { name: "Continue" }).click();
		await expect(editor(page)).toContainText(`Site · ${SEED.siteNames.fallCreek}`);
		await fillNew(page, code, "Synthetic site shade");
		await editor(page).getByRole("button", { name: "Save variable" }).click();
		await expect(page).toHaveURL(url => /\/library\/variables\/[0-9a-f-]{36}$/.test(url.pathname));
		const [[storedSite] = []] = sql(
			`SELECT site_id FROM fieldmaps.library_variables WHERE group_name = '${GROUP}' AND code = '${code}'`
		);
		expect(storedSite).toBe(siteId);

		// The site's variable is edited and deleted from its own page, like the project's.
		await settings(page).getByLabel("Question Text", { exact: true }).fill("Synthetic site shade at noon");
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic site shade at noon");
		await main(page).getByRole("button", { name: "Delete variable" }).click();
		await page.getByRole("dialog").getByRole("button", { name: "Delete variable" }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
		expect(variableByCode(code)).toBeNull();
	});

	test("a code taken after the page was read is refused by the library and said beside the code", async ({
		page
	}) => {
		const code = `SynthTaken${run}`;
		await page.goto(projectPath("library/variables/new?level=project"));
		await main(page).getByRole("button", { name: "Continue" }).click();
		await fillNew(page, code, "Synthetic taken code");
		const { organizationId, projectId } = manifest();
		const other = id(9);
		putVariables([
			{
				id: other,
				level: "project",
				organizationId,
				projectId,
				code,
				group: GROUP,
				section: "Record",
				settings: { label: "Someone else's", exportColumn: `Other_${code}`, kind: "text", source: SOURCE }
			}
		]);
		await editor(page).getByRole("button", { name: "Save variable" }).click();
		await expect(editor(page).getByLabel("Code", { exact: true })).toHaveAccessibleDescription(
			new RegExp(`This library already has a variable with the code ${code}\\.`)
		);
		await expect(editor(page)).toContainText("Nothing was saved.");
		await expect(editor(page).getByLabel("Question Text", { exact: true })).toHaveValue("Synthetic taken code");
		await expect(page).toHaveURL(url => url.pathname === projectPath("library/variables/new"));
	});

	test("edits a variable and saves it whole; the page shows the saved version", async ({ page }) => {
		await page.goto(projectVariable(EDITED.id));
		const wording = settings(page).getByLabel("Question Text", { exact: true });
		await wording.fill("Synthetic gate open today");
		await expect(settings(page).getByRole("status").filter({ hasText: "Unsaved changes" })).toBeVisible();
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(settings(page).getByRole("status").filter({ hasText: "All changes saved" })).toBeVisible();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic gate open today");
		const [[revision, label] = []] = sql(
			`SELECT revision, settings->>'label' FROM fieldmaps.library_variables WHERE id = '${EDITED.id}'`
		);
		expect(label).toBe("Synthetic gate open today");
		expect(Number(revision)).toBeGreaterThan(1);
		// A second save uses the version the first one returned, not the one the page first read.
		await wording.fill("Synthetic gate open at noon");
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic gate open at noon");
		await expectAxeClean(page, "a variable after a save");
	});

	test("a stale save keeps the edits, and Reload shows the version saved elsewhere", async ({ page }) => {
		await page.goto(projectVariable(STALE.id));
		sql(
			`UPDATE fieldmaps.library_variables
			SET settings = jsonb_set(settings, '{label}', '"Synthetic bench changed elsewhere"'), revision = revision + 1
			WHERE id = '${STALE.id}'`
		);
		const wording = settings(page).getByLabel("Question Text", { exact: true });
		await wording.fill("Synthetic bench in use, mine");
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(settings(page)).toContainText(
			"Nothing was saved. This variable changed since you opened it. Reload to see the latest."
		);
		await expect(wording).toHaveValue("Synthetic bench in use, mine");
		await expectAxeClean(page, "a stale save");
		await settings(page).getByRole("button", { name: "Reload" }).click();
		await expect(settings(page).getByLabel("Question Text", { exact: true })).toHaveValue(
			"Synthetic bench changed elsewhere"
		);
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic bench changed elsewhere");
	});

	test("someone else's save, read in after this page's own save, is never saved over", async ({ page }) => {
		await page.goto(projectVariable(OVER.id));
		// Hold this page's first save until someone else has saved too, so the page's read after it brings theirs.
		let held = false;
		await page.route(
			url => url.pathname === projectVariable(OVER.id),
			async route => {
				if (held || !route.request().headers()["next-action"]) return route.continue();
				held = true;
				const response = await route.fetch();
				sql(
					`UPDATE fieldmaps.library_variables
					SET settings = jsonb_set(settings, '{label}', '"Synthetic shade saved elsewhere"'), revision = revision + 1
					WHERE id = '${OVER.id}'`
				);
				await route.fulfill({ response });
			}
		);
		const wording = settings(page).getByLabel("Question Text", { exact: true });
		await wording.fill("Synthetic shade, mine first");
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic shade saved elsewhere");
		await expect(wording, "the editor keeps what it saved").toHaveValue("Synthetic shade, mine first");

		await wording.fill("Synthetic shade, mine again");
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(settings(page)).toContainText(
			"Nothing was saved. This variable changed since you opened it. Reload to see the latest."
		);
		const [[label] = []] = sql(
			`SELECT settings->>'label' FROM fieldmaps.library_variables WHERE id = '${OVER.id}'`
		);
		expect(label).toBe("Synthetic shade saved elsewhere");
		await settings(page).getByRole("button", { name: "Reload" }).click();
		await expect(wording).toHaveValue("Synthetic shade saved elsewhere");
	});

	test("what is typed while a new variable saves stays on the page and is saved to it next", async ({ page }) => {
		const code = `SynthHeld${run}`;
		await page.goto(projectPath("library/variables/new?level=project"));
		await main(page).getByRole("button", { name: "Continue" }).click();
		await fillNew(page, code, "Synthetic held create");
		let arrive = () => {};
		const arrived = new Promise<void>(resolve => (arrive = resolve));
		let release = () => {};
		const released = new Promise<void>(resolve => (release = resolve));
		await page.route(
			url => url.pathname === projectPath("library/variables/new"),
			async route => {
				if (!route.request().headers()["next-action"]) return route.continue();
				const response = await route.fetch();
				arrive();
				await released;
				await route.fulfill({ response });
			}
		);
		await editor(page).getByRole("button", { name: "Save variable" }).click();
		await arrived;
		const wording = editor(page).getByLabel("Question Text", { exact: true });
		await wording.fill("Synthetic held create, typed meanwhile");
		release();

		await expect(editor(page).getByRole("button", { name: "Save changes" })).toBeVisible();
		await expect(editor(page).getByRole("status").filter({ hasText: "Unsaved changes" })).toBeVisible();
		await expect(wording).toHaveValue("Synthetic held create, typed meanwhile");
		await expect(page).toHaveURL(url => url.pathname === projectPath("library/variables/new"));
		expect(variableByCode(code)?.settings.label).toBe("Synthetic held create");

		await page.unroute(url => url.pathname === projectPath("library/variables/new"));
		await editor(page).getByRole("button", { name: "Save changes" }).click();
		await expect(page).toHaveURL(url => /\/library\/variables\/[0-9a-f-]{36}$/.test(url.pathname));
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic held create, typed meanwhile");
		expect(variableByCode(code)?.settings.label).toBe("Synthetic held create, typed meanwhile");
	});

	test("a create whose reply is lost on the way back is checked by reading, and the variable made is offered", async ({
		page
	}) => {
		const code = `SynthLost${run}`;
		await page.goto(projectPath("library/variables/new?level=project"));
		await main(page).getByRole("button", { name: "Continue" }).click();
		await fillNew(page, code, "Synthetic lost reply");
		// The library makes the variable; its reply never reaches the browser. The read after it goes through.
		let lost = false;
		await page.route(
			url => url.pathname === projectPath("library/variables/new"),
			async route => {
				if (lost || !route.request().headers()["next-action"]) return route.continue();
				lost = true;
				await route.fetch();
				await route.abort("connectionreset");
			}
		);
		await editor(page).getByRole("button", { name: "Save variable" }).click();
		await expect(editor(page)).toContainText(
			`did not confirm the save. This library now has a variable with the code ${code}.`
		);
		const made = variableByCode(code);
		expect(made, "the create ran once").not.toBeNull();
		await expect(editor(page).getByRole("link", { name: `Open ${code}` })).toHaveAttribute(
			"href",
			projectVariable(made?.id ?? "")
		);
		await expect(editor(page).getByLabel("Question Text", { exact: true })).toHaveValue("Synthetic lost reply");
		await expect(page).toHaveURL(url => url.pathname === projectPath("library/variables/new"));
	});

	test("a change that would break another variable's rule is refused, naming it, and nothing is saved", async ({
		page
	}) => {
		await page.goto(projectVariable(PARENT.id));
		// The child's rule needs the answer "yes": take it out (a list keeps at least two answers).
		await settings(page).getByRole("button", { name: "Add an option" }).click();
		await settings(page).getByRole("textbox", { name: "Options: option 3" }).fill("Sometimes");
		await settings(page).getByRole("button", { name: "Remove options option 1" }).click();
		await expect(settings(page).getByRole("textbox", { name: "Options: option 1" })).toHaveValue("No");
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(settings(page)).toContainText("Nothing was saved. This change would break what other variables");
		await expect(settings(page)).toContainText(CHILD.code);
		const [[options] = []] = sql(
			`SELECT jsonb_array_length(settings->'options') FROM fieldmaps.library_variables WHERE id = '${PARENT.id}'`
		);
		expect(options).toBe("2");
	});

	test("saves a draft's question to the library with the parent its rule needs; the draft keeps the tags once saved", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const parentCode = `bench_${run}`;
		const childCode = `bench_who_${run}`;
		const formCode = `authoring-${run}-${Math.random().toString(36).slice(2, 6)}`;
		const base = blankDefinition(formCode, "Library authoring acceptance");
		const parent: RawQuestion = {
			id: parentCode,
			code: parentCode,
			exportColumn: parentCode,
			act: "Setting",
			label: "Synthetic bench in use",
			kind: "one",
			options: [
				{ code: "yes", label: "Yes" },
				{ code: "no", label: "No" }
			],
			source: "Added in Activity Maps — no workbook row"
		};
		const child: RawQuestion = {
			id: childCode,
			code: childCode,
			exportColumn: childCode,
			act: "Setting",
			label: "Synthetic who uses the bench",
			kind: "text",
			maxLength: 200,
			dependsOn: { kind: "equals", question: parentCode, option: "yes" },
			source: "Added in Activity Maps — no workbook row"
		};
		const other: RawQuestion = {
			...parent,
			id: `rain_${run}`,
			code: `rain_${run}`,
			exportColumn: `rain_${run}`,
			label: "Synthetic rain"
		};
		const both: RawQuestion = {
			...child,
			id: `both_${run}`,
			code: `both_${run}`,
			exportColumn: `both_${run}`,
			label: "Synthetic bench in the rain",
			dependsOn: {
				kind: "all",
				of: [
					{ kind: "equals", question: parentCode, option: "yes" },
					{ kind: "equals", question: other.id, option: "yes" }
				]
			}
		};
		await api("manager", "POST", `/v1/projects/${manifest().projectId}/forms`, {
			code: formCode,
			name: "Library authoring acceptance",
			schema_version: FORM_SCHEMA_VERSION,
			definition: { ...base, questions: [...base.questions, parent, child, other, both] }
		});
		const version = `${formCode}-v1`;
		await page.goto(projectPath(`forms/versions/${version}`));
		const questionSettings = page.getByRole("region", { name: "Question settings" });
		const dialog = page.getByRole("dialog", { name: "Save to library" });

		// A rule that needs two unsaved questions is told to save one first, and may be saved without it.
		await page.getByRole("list", { name: "Questions in this version" }).getByText(both.label).click();
		await questionSettings.getByRole("button", { name: "Save to library" }).click();
		await expect(dialog).toContainText(
			`Save ${parent.label} to the library first, or save this question without its rule.`
		);
		await expect(dialog.getByRole("button", { name: "Save to library" })).toHaveCount(0);
		await dialog.getByRole("checkbox", { name: "Save this question without its rule" }).check();
		await expect(dialog.getByRole("button", { name: "Save to library" })).toBeVisible();
		await dialog.getByRole("button", { name: "Cancel" }).click();

		await page.getByRole("list", { name: "Questions in this version" }).getByText(child.label).click();
		const opener = questionSettings.getByRole("button", { name: "Save to library" });

		// Cancel changes nothing and returns focus to the button.
		await opener.click();
		await expect(
			dialog.getByRole("checkbox", {
				name: `Also save ${parent.label}, which this question's display rule needs`
			})
		).toBeChecked();
		await expect(dialog).toContainText(childCode);
		await expectAxeClean(page, "the Save to library dialog");
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toHaveCount(0);
		await expect(opener).toBeFocused();

		await opener.click();
		await dialog.getByLabel(/^Group/).fill(GROUP);
		await dialog.getByRole("button", { name: "Save to library" }).click();
		await expect(dialog).toHaveCount(0);
		const source = questionSettings.getByRole("group", { name: "Library source" });
		await expect(source).toContainText(`From the Project library · ${childCode}`);
		await expect(page.getByText("Unsaved changes").first()).toBeVisible();

		const savedChild = variableByCode(childCode);
		const savedParent = variableByCode(parentCode);
		expect(savedParent?.level).toBe("project");
		expect(savedChild?.settings.dependsOn).toEqual({ kind: "equals", question: savedParent?.id, option: "yes" });

		await page.getByRole("button", { name: "Save draft", exact: true }).click();
		await expect(page.getByText("All changes saved.").first()).toBeVisible();
		const stored = await api<{ definition: RawDefinition }>(
			"manager",
			"GET",
			`/v1/projects/${manifest().projectId}/form-versions/${version}`
		);
		const byId = new Map(stored.definition.questions.map(question => [question.id, question]));
		expect(byId.get(childCode)?.librarySource).toMatchObject({
			variableId: savedChild?.id,
			code: childCode,
			edited: false
		});
		expect(byId.get(parentCode)?.librarySource).toMatchObject({
			variableId: savedParent?.id,
			code: parentCode,
			edited: false
		});
		expect(byId.get(childCode)?.dependsOn, "the form's own rule still names the question").toEqual(child.dependsOn);

		// Another form of the project finds the saved question in its library panel.
		const otherCode = `${formCode}-b`;
		await api("manager", "POST", `/v1/projects/${manifest().projectId}/forms`, {
			code: otherCode,
			name: "Library authoring panel check",
			schema_version: FORM_SCHEMA_VERSION,
			definition: blankDefinition(otherCode, "Library authoring panel check")
		});
		await page.goto(projectPath(`forms/versions/${otherCode}-v1`));
		await page.getByRole("button", { name: "Add from library", exact: true }).click();
		const panel = page
			.getByRole("region", { name: "Library", exact: true })
			.or(page.getByRole("dialog", { name: "Library" }));
		await panel.getByRole("searchbox").fill(childCode);
		await expect(panel.locator(`li[data-variable="${savedChild?.id}"]`)).toContainText(child.label);
	});
});

test.describe("an admin", () => {
	test.use({ storageState: authFile("admin") });

	test("adds an Organization variable from the organization's library, in Day and Dusk", async ({ page }) => {
		const code = `SynthOrg${run}`;
		await page.goto(orgPath("library"));
		await showTheme(page, "dusk");
		await main(page).getByRole("link", { name: "New variable" }).click();
		await expect(main(page).getByRole("radio", { name: /^Organization/ })).toBeChecked();
		await expectAxeClean(page, "New variable's level step in Dusk");
		await main(page).getByRole("button", { name: "Continue" }).click();
		await fillNew(page, code, "Synthetic organization note");
		await expectAxeClean(page, "New variable's settings in Dusk");
		await editor(page).getByRole("button", { name: "Save variable" }).click();
		await expect(page).toHaveURL(
			url => url.pathname.startsWith(orgPath("library/variables/")) && /\/[0-9a-f-]{36}$/.test(url.pathname)
		);
		expect(variableByCode(code)?.level).toBe("organization");

		// The admin edits it in place, as a manager edits a project's variable.
		await settings(page).getByLabel("Question Text", { exact: true }).fill("Synthetic organization note, edited");
		await settings(page).getByRole("button", { name: "Save changes" }).click();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic organization note, edited");
		expect(variableByCode(code)?.settings.label).toBe("Synthetic organization note, edited");
	});
});

test.describe("a viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("is offered no New variable and no editor", async ({ page }) => {
		await page.goto(projectPath("library"));
		await expect(main(page).getByRole("link", { name: "New variable" })).toHaveCount(0);
		await page.goto(projectVariable(EDITED.id));
		await expect(main(page).getByRole("button", { name: /save|delete/i })).toHaveCount(0);
		await expect(main(page)).toContainText("This project's variables are changed by its managers.");
	});
});

test.describe("at 1024 px", () => {
	test.use({ storageState: authFile("manager"), viewport: { width: 1024, height: 768 } });

	test("New variable and the editor fit without sideways scroll", async ({ page }, testInfo) => {
		test.skip(testInfo.project.name !== "desktop-1440", "Checked once, from the desktop project.");
		await page.goto(projectPath("library/variables/new?level=project"));
		await main(page).getByRole("button", { name: "Continue" }).click();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
		await page.goto(projectVariable(EDITED.id));
		await expect(settings(page).getByRole("button", { name: "Save changes" })).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
		await expectAxeClean(page, "the editor at 1024 px");
	});
});
