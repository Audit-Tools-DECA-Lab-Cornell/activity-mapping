import { expect, type Locator, type Page, test } from "@playwright/test";

import { api } from "./support/api";
import { authFile } from "./support/auth";
import {
	checkedUuid,
	expectAxeClean,
	putVariables,
	removeVariables,
	sql,
	type SyntheticVariable,
	universalIdOf
} from "./support/library";
import { manifest, orgPath, projectPath } from "./support/manifest";

/**
 * WEB-67 acceptance (LIBRARY-UI.md section 7): the first, second and fourth flows, end to end through the UI, at
 * 1440, 768 and 390 px, in Day and Dusk, for an owner, a manager and a viewer. Local stack only. The library panel
 * sits beside the questions from 1024 px and is a sheet below that.
 *
 * Substitutions, because DB-24 has not seeded Janet's Universal recipes: "Standard Short Form" is a fictional
 * Organization template ("Synthetic short form") of Universal Age1, Clothing1 and PlayType1 plus a fictional
 * Organization variable; Wildlife1 and Wildlife2 are fictional Organization variables (the child's rule needs the
 * parent). Everything fictional is removed afterwards; published versions are retired.
 */

const GROUP = "Synthetic flows";
const SAVED_GROUP = "Site specifics";
const SOURCE = "Synthetic local acceptance row";
const id = (n: number) => `7e670000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WILD1 = { id: id(1), code: "SynthWildlife1", label: "Synthetic wildlife seen", column: "Synth_Wildlife_Seen" };
const WILD2 = { id: id(2), code: "SynthWildlife2", label: "Synthetic wildlife kind", column: "Synth_Wildlife_Kind" };
const GATE = { id: id(3), code: "SynthOrgGate1", label: "Synthetic gate state", column: "Synth_Org_Gate" };
const TEMPLATE = { id: id(50), name: "Synthetic short form", description: "Fictional template for WEB-67 acceptance." };
const run = Date.now().toString(36).slice(-5);

type Theme = "day" | "dusk";
const THEMES: readonly Theme[] = ["day", "dusk"];

/** Opens every page of the test in the theme, as the account menu's choice kept in this browser would. */
/** The theme the running test opens pages in; checkScreen checks every screen against it. */
let currentTheme: Theme = "day";

function useTheme(theme: Theme) {
	test.beforeEach(async ({ page }) => {
		currentTheme = theme;
		await page.addInitScript(choice => {
			try {
				localStorage.setItem("fm-theme", choice);
			} catch {
				// Storage refused: the check below fails and says so.
			}
		}, theme);
	});
	test.afterEach(async ({ page }) => {
		if (page.url().startsWith("http")) await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
	});
}

/** What one role's run made, for the viewer and the clean-up. */
const made: { versions: string[]; savedCodes: string[]; managerSaved: Partial<Record<Theme, string>> } = {
	versions: [],
	savedCodes: [],
	managerSaved: {}
};

function literal(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

function setUp() {
	const { organizationId } = manifest();
	const org = { level: "organization" as const, organizationId, group: GROUP, section: "Setting" as const };
	const yesNo = [
		{ code: "yes", label: "Yes" },
		{ code: "no", label: "No" }
	];
	const variables: SyntheticVariable[] = [
		{
			...org,
			id: WILD1.id,
			code: WILD1.code,
			settings: { label: WILD1.label, exportColumn: WILD1.column, kind: "one", options: yesNo, source: SOURCE }
		},
		{
			...org,
			id: WILD2.id,
			code: WILD2.code,
			settings: {
				label: WILD2.label,
				exportColumn: WILD2.column,
				kind: "text",
				maxLength: 200,
				source: SOURCE,
				dependsOn: { kind: "equals", question: WILD1.id, option: "yes" }
			}
		},
		{
			...org,
			id: GATE.id,
			code: GATE.code,
			settings: {
				label: GATE.label,
				exportColumn: GATE.column,
				kind: "one",
				options: [
					{ code: "open", label: "Open" },
					{ code: "closed", label: "Closed" }
				],
				source: SOURCE
			}
		}
	];
	putVariables(variables);
	const items = [universalIdOf("Age1"), universalIdOf("Clothing1"), universalIdOf("PlayType1"), GATE.id]
		.map((variable, position) => `('${TEMPLATE.id}', ${position}, '${checkedUuid(variable)}')`)
		.join(", ");
	sql(
		`DELETE FROM fieldmaps.form_templates WHERE id = '${TEMPLATE.id}';
		INSERT INTO fieldmaps.form_templates (id, level, organization_id, name, description, round)
		VALUES ('${TEMPLATE.id}', 'organization', '${checkedUuid(organizationId)}', ${literal(TEMPLATE.name)}, ${literal(TEMPLATE.description)}, 'standard');
		INSERT INTO fieldmaps.form_template_variables (template_id, position, variable_id) VALUES ${items};`
	);
}

async function tearDown() {
	const project = manifest().projectId;
	for (const version of made.versions) {
		await api("manager", "POST", `/v1/projects/${project}/form-versions/${version}/retire`).catch(() => undefined);
	}
	sql(`DELETE FROM fieldmaps.form_templates WHERE id = '${TEMPLATE.id}'`);
	// Only this run's rows: the fictional group in this organization, and the codes this run saved in this project.
	const organization = checkedUuid(manifest().organizationId);
	const projectId = checkedUuid(project);
	const saved = made.savedCodes.length ? made.savedCodes.map(literal).join(", ") : "NULL";
	const rows = sql(
		`SELECT id FROM fieldmaps.library_variables WHERE level <> 'universal' AND (
			(group_name = '${GROUP}' AND organization_id = '${organization}')
			OR (level = 'project' AND project_id = '${projectId}' AND code IN (${saved}))
		)`
	).map(([value]) => checkedUuid(value ?? ""));
	removeVariables(rows);
}

test.beforeAll(setUp);
test.afterAll(tearDown);

const main = (page: Page) => page.getByRole("main");
const questionList = (page: Page) => page.getByRole("list", { name: "Questions in this version" });
/** The library panel: beside the questions from 1024 px, a full-height sheet below. */
const libraryPanel = (page: Page): Locator =>
	(page.viewportSize()?.width ?? 0) >= 1024
		? page.getByRole("region", { name: "Library", exact: true })
		: page.getByRole("dialog", { name: "Library", exact: true });
const settingsOf = (page: Page): Locator =>
	page
		.getByRole("region", { name: "Question settings" })
		.or(page.getByRole("dialog", { name: "Question settings" }))
		.first();
const saveDraft = (page: Page) => page.getByRole("button", { name: "Save draft", exact: true });

/** Both checks on the screen as it stands: no sideways scroll at this width, and axe. */
async function checkScreen(page: Page, what: string) {
	await expect(page.locator("html"), `${what} is in ${currentTheme}`).toHaveAttribute("data-theme", currentTheme);
	await noSidewaysScroll(page, what);
	await expectAxeClean(page, what);
}

async function noSidewaysScroll(page: Page, what: string) {
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		`${what} fits ${page.viewportSize()?.width} px without sideways scroll`
	).toBe(true);
}

function storedQuestions(version: string): { id: string; label: string; librarySource?: { code: string } }[] {
	const project = checkedUuid(manifest().projectId);
	const [[definition] = []] = sql(
		`SELECT v.definition::text FROM fieldmaps.form_versions v JOIN fieldmaps.forms f ON f.id = v.form_id
		WHERE f.project_id = '${project}' AND f.code || '-v' || v.version = ${literal(version)}`
	);
	return JSON.parse(definition ?? "{}").questions ?? [];
}

function versionState(version: string): string {
	const project = checkedUuid(manifest().projectId);
	const [[state] = []] = sql(
		`SELECT v.state FROM fieldmaps.form_versions v JOIN fieldmaps.forms f ON f.id = v.form_id
		WHERE f.project_id = '${project}' AND f.code || '-v' || v.version = ${literal(version)}`
	);
	return state ?? "";
}

/** Flow 1: build a form from the library, then publish it. Returns the draft's version code. */
async function buildFormFromLibrary(page: Page, who: string): Promise<string> {
	const code = `flow-${who}-${run}`;
	const version = `${code}-v1`;
	const custom = `Synthetic custom item ${who}`;

	// 1. Forms, New form, choose the template, name it. A draft opens with its questions, each tagged.
	await page.goto(projectPath("forms"));
	await checkScreen(page, "Forms");
	await main(page).getByRole("button", { name: "New form", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New form" });
	await dialog.getByRole("radio", { name: TEMPLATE.name }).check();
	await dialog.getByLabel("Form name").fill(`Synthetic flow form ${who} ${run}`);
	await dialog.getByLabel("Form Code").fill(code);
	await checkScreen(page, "New form with a template chosen");
	await dialog.getByRole("button", { name: "Create form", exact: true }).click();
	await expect(page).toHaveURL(url => url.pathname === projectPath(`forms/versions/${version}`));
	made.versions.push(version);
	await expect(questionList(page).getByRole("listitem")).toHaveCount(4);
	await expect(questionList(page)).toContainText("Child Age range");
	await expect(questionList(page)).toContainText(GATE.label);
	expect(
		storedQuestions(version).every(question => question.librarySource),
		"every template question is tagged"
	).toBe(true);
	await checkScreen(page, "the draft editor");

	// 2. Add from library, search "wildlife", tick Wildlife2. The panel says it also adds Wildlife1. Add 2 questions.
	await main(page).getByRole("button", { name: "Add from library", exact: true }).click();
	const panel = libraryPanel(page);
	await expect(panel).toBeVisible();
	await panel.getByRole("searchbox").fill("wildlife");
	await panel.locator(`li[data-variable="${WILD2.id}"]`).getByRole("checkbox").check();
	await expect(panel).toContainText(`Also adds ${WILD1.code}`);
	await checkScreen(page, "the library sheet with a child ticked");
	await panel.getByRole("button", { name: "Add 2 questions", exact: true }).click();
	await expect(panel).toBeHidden();
	await expect(questionList(page)).toContainText(WILD1.label);
	await expect(questionList(page)).toContainText(WILD2.label);

	// 3. Add a question for one custom item. Save the draft. Publish as today.
	await main(page).getByRole("button", { name: "Add a question", exact: true }).click();
	const add = page.getByRole("dialog", { name: "Add a question" });
	await add.getByLabel("Question Text").fill(custom);
	await checkScreen(page, "Add a question");
	await add.getByLabel("Answer format").selectOption("one");
	await add.getByRole("button", { name: "Add question", exact: true }).click();
	await expect(questionList(page)).toContainText(custom);
	await saveDraft(page).click();
	await expect(saveDraft(page)).toHaveAccessibleDescription("All changes saved.", { timeout: 30_000 });
	const stored = storedQuestions(version);
	expect(stored.map(question => question.label)).toContain(custom);
	expect(stored.find(question => question.label === WILD2.label)?.librarySource?.code).toBe(WILD2.code);

	await page.getByRole("link", { name: "Publish", exact: true }).first().click();
	await expect(page).toHaveURL(url => url.pathname === projectPath(`forms/versions/${version}/publish`));
	await checkScreen(page, "Publish");
	await page.getByRole("checkbox").first().check();
	await page.getByRole("button", { name: /^Publish\b/ }).click();
	await expect.poll(() => versionState(version), { timeout: 30_000 }).toBe("published");
	return version;
}

/** Flow 2: keep a question for next time. Returns the saved variable's code. */
async function keepQuestion(page: Page, who: string): Promise<string> {
	const code = `flow_${who}_${run}`;
	const draftCode = `flow-keep-${who}-${run}`;
	const otherCode = `flow-other-${who}-${run}`;
	const label = `Synthetic site specific ${who}`;

	// A draft with a custom question, made in the UI.
	for (const [formCode, name] of [
		[draftCode, `Synthetic keep ${who} ${run}`],
		[otherCode, `Synthetic other ${who} ${run}`]
	] as const) {
		await page.goto(projectPath("forms"));
		await main(page).getByRole("button", { name: "New form", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "New form" });
		await dialog.getByRole("radio", { name: "Blank" }).check();
		await dialog.getByLabel("Form name").fill(name);
		await dialog.getByLabel("Form Code").fill(formCode);
		await dialog.getByRole("button", { name: "Create form", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath(`forms/versions/${formCode}-v1`));
	}
	await page.goto(projectPath(`forms/versions/${draftCode}-v1`));
	await main(page).getByRole("button", { name: "Add a question", exact: true }).click();
	const add = page.getByRole("dialog", { name: "Add a question" });
	await add.getByLabel("Question Text").fill(label);
	await add.getByLabel("Answer format").selectOption("one");
	await add.getByRole("button", { name: "Add question", exact: true }).click();

	// 1. Select the custom question. Save to library, level Project, group "Site specifics". Save.
	await questionList(page).getByText(label).click();
	const settings = settingsOf(page);
	await settings.getByRole("button", { name: "Save to library" }).click();
	const save = page.getByRole("dialog", { name: "Save to library" });
	await expect(save).toBeVisible();
	await save.getByRole("combobox", { name: "Level" }).selectOption({ label: "Project" });
	await save.getByRole("combobox", { name: "Group" }).fill(SAVED_GROUP);
	await save.getByRole("textbox", { name: "Code" }).fill(code);
	await checkScreen(page, "Save to library");
	await save.getByRole("button", { name: "Save to library" }).click();
	await expect(save).toHaveCount(0);
	await expect(settingsOf(page).getByRole("group", { name: "Library source" })).toContainText(
		`From the Project library · ${code}`
	);
	made.savedCodes.push(code);
	await saveDraft(page).click();
	await expect(saveDraft(page)).toHaveAccessibleDescription("All changes saved.", { timeout: 30_000 });

	// 2. In any other form of the project, Add from library shows it under Project.
	await page.goto(projectPath(`forms/versions/${otherCode}-v1`));
	await main(page).getByRole("button", { name: "Add from library", exact: true }).click();
	const panel = libraryPanel(page);
	await panel.getByRole("searchbox").fill(code);
	const [[savedId] = []] = sql(
		`SELECT id FROM fieldmaps.library_variables WHERE level = 'project' AND code = ${literal(code)}`
	);
	const row = panel.locator(`li[data-variable="${checkedUuid(savedId ?? "")}"]`);
	await expect(row).toContainText(label);
	await panel
		.getByRole("group", { name: "Level" })
		.getByRole("button", { name: /^Project \d+ variables?$/ })
		.click();
	await expect(row).toBeVisible();
	await expect(row).toContainText(label);
	await checkScreen(page, "the library sheet filtered to Project");
	return code;
}

/** Flow 4: change a variable. The note says forms keep their copy and which templates will use the new version. */
async function changeVariable(page: Page, path: string, variableId: string, expectTemplate: boolean, theme: Theme) {
	await page.goto(path);
	await checkScreen(page, "the variable page");
	const option = main(page).getByRole("textbox", { name: "Options: option 1" });
	const edited = `Edited ${run} ${theme}`;
	await option.fill(edited);
	await expect(main(page)).toContainText("Forms that already use this variable keep their copy.");
	if (expectTemplate)
		await expect(main(page)).toContainText(`1 form template will use the new version: ${TEMPLATE.name}`);
	await checkScreen(page, "the variable editor");
	await main(page).getByRole("button", { name: "Save changes", exact: true }).click();
	await expect(main(page).getByText("Unsaved changes")).toHaveCount(0, { timeout: 30_000 });
	await expect
		.poll(() => {
			const [[settings] = []] = sql(
				`SELECT settings::text FROM fieldmaps.library_variables WHERE id = '${checkedUuid(variableId)}'`
			);
			return JSON.parse(settings ?? "{}").options?.[0]?.label;
		})
		.toBe(edited);
	await page.screenshot({ path: test.info().outputPath("after-save.png"), fullPage: true });
	return edited;
}

for (const theme of THEMES) {
	const savedCode = () => made.managerSaved[theme] ?? "missing";
	const savedId = () => {
		const [[found] = []] = sql(
			`SELECT id FROM fieldmaps.library_variables WHERE level = 'project' AND code = ${literal(savedCode())}`
		);
		return checkedUuid(found ?? "");
	};

	test.describe.serial(`an organization owner, in ${theme}`, () => {
		test.use({ storageState: authFile("owner") });
		useTheme(theme);

		test("flow 1: builds a form from the library and publishes it", async ({ page }) => {
			test.setTimeout(300_000);
			await buildFormFromLibrary(page, `owner-${theme}`);
		});

		test("flow 2: keeps a question for next time", async ({ page }) => {
			test.setTimeout(300_000);
			await keepQuestion(page, `owner-${theme}`);
		});

		test("flow 4: changes an Organization variable a template lists", async ({ page }) => {
			test.setTimeout(180_000);
			// The owner's published form, made in flow 1, keeps the copy it was made with.
			const copyOption = () =>
				(
					storedQuestions(`flow-owner-${theme}-${run}-v1`).find(question => question.label === GATE.label) as
						| { options?: { label: string }[] }
						| undefined
				)?.options?.[0]?.label;
			const before = copyOption();
			expect(before, "the published form has a copy of the variable").toBeTruthy();
			const edited = await changeVariable(page, orgPath(`library/variables/${GATE.id}`), GATE.id, true, theme);
			const [[settings] = []] = sql(
				`SELECT settings::text FROM fieldmaps.library_variables WHERE id = '${GATE.id}'`
			);
			expect(JSON.parse(settings ?? "{}").options[0].label).toBe(edited);
			expect(copyOption()).toBe(before);
			expect(copyOption()).not.toBe(edited);
		});
	});

	test.describe.serial(`a project manager, in ${theme}`, () => {
		test.use({ storageState: authFile("manager") });
		useTheme(theme);

		test("flow 1: builds a form from the library and publishes it", async ({ page }) => {
			test.setTimeout(300_000);
			await buildFormFromLibrary(page, `manager-${theme}`);
		});

		test("flow 2: keeps a question for next time", async ({ page }) => {
			test.setTimeout(300_000);
			made.managerSaved[theme] = await keepQuestion(page, `manager-${theme}`);
		});

		test("flow 4: changes the Project variable it saved", async ({ page }) => {
			test.setTimeout(180_000);
			await changeVariable(page, projectPath(`library/variables/${savedId()}`), savedId(), false, theme);
		});

		test("flow 4: sees an Organization variable read-only, with no disabled buttons", async ({ page }) => {
			await page.goto(projectPath(`library/variables/${GATE.id}`));
			await expect(page.getByRole("heading", { level: 1, name: GATE.label })).toBeVisible();
			await expect(main(page)).toContainText(`Edited ${run} ${theme}`);
			await checkScreen(page, "an Organization variable, read-only for a manager");
			await expect(main(page).getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
			await expect(main(page).locator("button:disabled")).toHaveCount(0);
		});
	});

	test.describe.serial(`a project viewer, in ${theme}`, () => {
		test.use({ storageState: authFile("viewer") });
		useTheme(theme);

		test("flow 1: cannot start a form, from a template or otherwise, and a published form offers no library", async ({
			page
		}) => {
			await page.goto(projectPath("forms"));
			await expect(main(page).getByRole("button", { name: "New form", exact: true })).toHaveCount(0);
			await page.goto(projectPath(`library/templates/${TEMPLATE.id}`));
			await expect(page.getByRole("heading", { level: 1, name: TEMPLATE.name })).toBeVisible();
			await expect(main(page).getByRole("link", { name: "Start a form from this" })).toHaveCount(0);
			await checkScreen(page, "a viewer's template page");
			await page.goto(projectPath(`forms/versions/flow-manager-${theme}-${run}-v1`));
			await expect(questionList(page)).toContainText(WILD2.label);
			await expect(main(page).getByRole("button", { name: "Add from library", exact: true })).toHaveCount(0);
			await expect(main(page).getByRole("button", { name: "Add a question", exact: true })).toHaveCount(0);
			await checkScreen(page, "a viewer's published form");
		});

		test("flow 2: sees the manager's kept question under Project, and no Save to library", async ({ page }) => {
			// A viewer cannot open a draft at all; on a published form a selected question offers no Save to library.
			await page.goto(projectPath(`forms/versions/flow-keep-manager-${theme}-${run}-v1`));
			await expect(page.getByRole("heading", { level: 1, name: "This version is not available" })).toBeVisible();
			await expect(main(page)).toContainText("which only project managers can see");
			await page.goto(projectPath(`forms/versions/flow-manager-${theme}-${run}-v1`));
			await questionList(page).getByText(`Synthetic custom item manager-${theme}`).click();
			await expect(page.getByRole("button", { name: "Save to library" })).toHaveCount(0);
			await page.goto(projectPath("library"));
			await checkScreen(page, "a viewer's Library page");
			await expect(main(page)).toContainText(savedCode());
		});

		test("flow 4: opens a variable read-only: no editor, no disabled buttons", async ({ page }) => {
			await page.goto(projectPath(`library/variables/${savedId()}`));
			await expect(
				page.getByRole("heading", { level: 1, name: `Synthetic site specific manager-${theme}` })
			).toBeVisible();
			await expect(main(page)).toContainText(`Edited ${run} ${theme}`);
			await expect(main(page).getByRole("textbox", { name: "Options: option 1" })).toHaveCount(0);
			await expect(main(page).getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
			await expect(main(page).locator("button:disabled")).toHaveCount(0);
			await checkScreen(page, "a viewer's variable page");
		});
	});
}
