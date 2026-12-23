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
import { manifest, orgPath, projectPath, SEED } from "./support/manifest";

/**
 * Plans WEB-68 to WEB-70 and the template part of WEB-56 (LIBRARY-UI.md section 6, contract "Templates"): the Form
 * templates view on both Library pages, the read-only template page, the organization's template editor, New
 * form from a template, and templates named where a variable is used or refused. Local stack only, on an API and
 * database with BE-30 and DB-24 (the reference-template migration applied to the local database).
 *
 * Every variable and template here is fictional, in the group "Synthetic templates" or named "Synthetic …", and is
 * removed after the run; no Universal template is written (none is approved yet). Forms cannot be deleted, so each
 * run starts new ones under its own codes.
 */

const GROUP = "Synthetic templates";
const SOURCE = "Synthetic local acceptance row";
const id = (n: number) => `7e680000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PARENT = {
	id: id(1),
	code: "SynthTplParent1",
	label: "Synthetic shelter present",
	column: "Synthetic_Tpl_Parent"
};
const CHILD = { id: id(2), code: "SynthTplChild1", label: "Synthetic shelter kind", column: "Synthetic_Tpl_Child" };
const PLAIN = { id: id(3), code: "SynthTplPlain1", label: "Synthetic site remark", column: "Synthetic_Tpl_Plain" };
/** The same data column as PLAIN: the two cannot share a template. */
const SAME = { id: id(4), code: "SynthTplSame1", label: "Synthetic site remark again", column: "Synthetic_Tpl_Plain" };
/** A Project variable: a template can never list it, so the organization's panel never offers it. */
const PROJECT_ONLY = {
	id: id(5),
	code: "SynthTplProject1",
	label: "Synthetic project-only remark",
	column: "Synthetic_Tpl_Proj"
};
const LISTED = {
	id: id(50),
	name: "Synthetic shelter template",
	description: "Fictional template for local acceptance only."
};
/** Universal Age1 and PLAIN: changing PLAIN's data column to Age1's would leave this template with two on one column. */
const COLUMNS = {
	id: id(51),
	name: "Synthetic column template",
	description: "Fictional template for local acceptance only."
};
const run = Date.now().toString(36).slice(-5);

function syntheticVariables(): SyntheticVariable[] {
	const { organizationId, projectId } = manifest();
	const org = { level: "organization" as const, organizationId, group: GROUP, section: "Setting" as const };
	const text = (label: string, column: string, more: Record<string, unknown> = {}) => ({
		label,
		exportColumn: column,
		kind: "text",
		maxLength: 200,
		source: SOURCE,
		...more
	});
	return [
		{
			...org,
			id: PARENT.id,
			code: PARENT.code,
			settings: {
				label: PARENT.label,
				exportColumn: PARENT.column,
				kind: "one",
				options: [
					{ code: "yes", label: "Yes" },
					{ code: "no", label: "No" }
				],
				source: SOURCE
			}
		},
		{
			...org,
			id: CHILD.id,
			code: CHILD.code,
			settings: text(CHILD.label, CHILD.column, {
				dependsOn: { kind: "equals", question: PARENT.id, option: "yes" }
			})
		},
		{ ...org, id: PLAIN.id, code: PLAIN.code, section: "Record", settings: text(PLAIN.label, PLAIN.column) },
		{ ...org, id: SAME.id, code: SAME.code, section: "Record", settings: text(SAME.label, SAME.column) },
		{
			level: "project",
			organizationId,
			projectId,
			group: GROUP,
			section: "Record",
			id: PROJECT_ONLY.id,
			code: PROJECT_ONLY.code,
			settings: text(PROJECT_ONLY.label, PROJECT_ONLY.column)
		}
	];
}

function literal(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

/** An Organization template written straight into the local database, in the order given. */
function putTemplate(template: { id: string; name: string; description: string; variableIds: readonly string[] }) {
	const org = checkedUuid(manifest().organizationId);
	const items = template.variableIds
		.map((variable, position) => `('${checkedUuid(template.id)}', ${position}, '${checkedUuid(variable)}')`)
		.join(", ");
	sql(
		`DELETE FROM fieldmaps.form_templates WHERE id = '${checkedUuid(template.id)}';
		INSERT INTO fieldmaps.form_templates (id, level, organization_id, name, description, round)
		VALUES ('${checkedUuid(template.id)}', 'organization', '${org}', ${literal(template.name)}, ${literal(template.description)}, 'standard');
		INSERT INTO fieldmaps.form_template_variables (template_id, position, variable_id) VALUES ${items};`
	);
}

/** Every synthetic template of the organization, then the synthetic variables, which templates may not outlive. */
function removeSynthetic(): void {
	const org = checkedUuid(manifest().organizationId);
	sql(
		`DELETE FROM fieldmaps.form_templates WHERE level = 'organization' AND organization_id = '${org}' AND name LIKE 'Synthetic %'`
	);
	const rows = sql(
		`SELECT id FROM fieldmaps.library_variables WHERE group_name = '${GROUP}' AND level <> 'universal'`
	).map(([value]) => checkedUuid(value ?? ""));
	removeVariables(rows);
}

/** A template as stored: its revision and its ordered references. */
function storedTemplate(name: string): { id: string; revision: number; ids: string[] } | null {
	const org = checkedUuid(manifest().organizationId);
	const [[found, revision] = []] = sql(
		`SELECT id, revision FROM fieldmaps.form_templates WHERE organization_id = '${org}' AND name = ${literal(name)}`
	);
	if (!found) return null;
	const ids = sql(
		`SELECT variable_id FROM fieldmaps.form_template_variables WHERE template_id = '${checkedUuid(found)}' ORDER BY position`
	).map(([value]) => value ?? "");
	return { id: found, revision: Number(revision), ids };
}

/** The labels of a form's first draft, in its order. */
function draftLabels(formCode: string): string[] {
	const project = checkedUuid(manifest().projectId);
	const [[definition] = []] = sql(
		`SELECT v.definition::text FROM fieldmaps.form_versions v JOIN fieldmaps.forms f ON f.id = v.form_id
		WHERE f.project_id = '${project}' AND f.code = ${literal(formCode)} ORDER BY v.version LIMIT 1`
	);
	const questions = (JSON.parse(definition ?? "{}").questions ?? []) as { label: string }[];
	return questions.map(question => question.label);
}

test.beforeAll(() => {
	removeSynthetic();
	putVariables(syntheticVariables());
	putTemplate({ ...LISTED, variableIds: [PARENT.id, CHILD.id] });
	putTemplate({ ...COLUMNS, variableIds: [universalIdOf("Age1"), PLAIN.id] });
});
test.afterAll(removeSynthetic);

const main = (page: Page) => page.getByRole("main");
const templatesIsland = (page: Page) => page.getByRole("region", { name: "Form templates" });
const variableList = (page: Page) => page.getByRole("list", { name: "Variables in this template, in order" });
const wide = (page: Page) => (page.viewportSize()?.width ?? 0) >= 1024;
/** The library panel: beside the list from 1024 px, a full-height sheet below. */
const libraryPanel = (page: Page): Locator =>
	wide(page)
		? page.getByRole("region", { name: "Library", exact: true })
		: page.getByRole("dialog", { name: "Library", exact: true });
const rowOf = (panel: Locator, variableId: string) => panel.locator(`li[data-variable="${variableId}"]`);
const listStatus = (page: Page) =>
	main(page)
		.getByRole("status")
		.filter({ hasText: /moved|removed|Keep|uses this/ });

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

/** Holds every Server Action this page sends, never answering: a request whose answer does not come. */
async function holdActions(page: Page, pathname: string) {
	await page.route(
		url => url.pathname === pathname,
		async route => {
			const request = route.request();
			if (request.method() === "POST" && request.headers()["next-action"]) return;
			await route.fallback();
		}
	);
}

/** Ticks variables in the library panel and adds them. */
async function addFromLibrary(page: Page, ids: readonly string[], addLabel: string) {
	await main(page).getByRole("button", { name: "Add from library", exact: true }).click();
	const panel = libraryPanel(page);
	await expect(panel).toBeVisible();
	for (const variableId of ids) await rowOf(panel, variableId).getByRole("checkbox").check();
	await panel.getByRole("button", { name: addLabel, exact: true }).click();
	await expect(panel).toBeHidden();
}

test.describe("an organization owner", () => {
	test.use({ storageState: authFile("owner") });

	test("sees the organization's templates beside the variables, with round, count and level, in Day and Dusk", async ({
		page
	}) => {
		await page.goto(orgPath("library/templates"));
		const tabs = page.getByRole("navigation", { name: "Library" });
		await expect(tabs.getByRole("link", { name: "Form templates" })).toHaveAttribute("aria-current", "page");
		await expect(tabs.getByRole("link", { name: "Variables" })).toHaveAttribute("href", orgPath("library"));
		const island = templatesIsland(page);
		const row = island.locator("tr:visible, li:visible").filter({ hasText: LISTED.name });
		await expect(row).toContainText("Behaviour");
		await expect(row).toContainText("2 variables");
		await expect(row).toContainText("Organization");
		await expect(row).toContainText(LISTED.description);
		await expect(island.getByRole("link", { name: "New template" })).toHaveAttribute(
			"href",
			orgPath("library/templates/new")
		);
		await expect(island.getByRole("link", { name: /Start a form from this/ })).toHaveCount(0);
		await expectAxeClean(page, "the organization's Form templates (Day)");
		await showTheme(page, "dusk");
		await expectAxeClean(page, "the organization's Form templates (Dusk)");
		await showTheme(page, "day");
	});

	test("builds a template: parents first, refused moves and removals, a blocked data column, save, then delete", async ({
		page
	}) => {
		const name = `Synthetic built ${run}`;
		await page.goto(orgPath("library/templates/new"));
		await expect(page.getByRole("heading", { level: 1, name: "New form template" })).toBeVisible();
		await expect(main(page).getByRole("button", { name: "Add a question" })).toHaveCount(0);
		await expect(main(page)).toContainText("Templates hold library variables only.");
		await expect(main(page).getByRole("link", { name: "New variable" })).toHaveAttribute(
			"href",
			orgPath("library/variables/new?level=organization")
		);
		await page.getByLabel("Name", { exact: true }).fill(name);

		// The child brings its parent, which arrives first; the organization's library never offers a Project variable.
		await main(page).getByRole("button", { name: "Add from library", exact: true }).click();
		const panel = libraryPanel(page);
		await expect(rowOf(panel, PROJECT_ONLY.id)).toHaveCount(0);
		await expect(panel.getByRole("button", { name: /^Project\b/ })).toHaveCount(0);
		await rowOf(panel, CHILD.id).getByRole("checkbox").check();
		await expect(rowOf(panel, CHILD.id)).toContainText(`Also adds ${PARENT.code}`);
		await panel.getByRole("button", { name: "Add 2 variables", exact: true }).click();
		await expect(variableList(page).getByRole("listitem")).toHaveText([
			new RegExp(PARENT.label),
			new RegExp(CHILD.label)
		]);

		// A move above the parent and the parent's removal are refused, with the reasons.
		await page.getByRole("button", { name: `Move ${CHILD.code} up` }).click();
		await expect(listStatus(page)).toHaveText(
			`Keep “${CHILD.label}” after “${PARENT.label}” because it uses that answer.`
		);
		await page.getByRole("button", { name: `Remove ${PARENT.code} from the template` }).click();
		await expect(listStatus(page)).toHaveText(
			`“${CHILD.label}” uses this variable's answer. Remove ${CHILD.code} first.`
		);

		// A variable on a data column the template already uses cannot be ticked.
		await addFromLibrary(page, [PLAIN.id], "Add 1 variable");
		await main(page).getByRole("button", { name: "Add from library", exact: true }).click();
		await expect(rowOf(libraryPanel(page), SAME.id)).toContainText(
			`Uses the same data column as ${PLAIN.code} in this template. Remove ${PLAIN.code} first.`
		);
		await expect(rowOf(libraryPanel(page), PLAIN.id)).toContainText("In this template · Position 3");
		await page.keyboard.press("Escape");
		await expect(main(page).getByRole("button", { name: "Add from library", exact: true })).toBeFocused();

		// Keyboard: a move that is allowed, focus staying on the moved row.
		const up = page.getByRole("button", { name: `Move ${PLAIN.code} up` });
		await up.focus();
		await page.keyboard.press("Enter");
		await expect(listStatus(page)).toHaveText(`${PLAIN.code} moved to position 2.`);
		await expect(page.getByRole("button", { name: `Move ${PLAIN.code} up` })).toBeFocused();

		// As observers see it: read after a fresh library read, in the list's order (C5).
		await main(page).getByRole("button", { name: "Show as observers see it", exact: true }).click();
		await expect(page.getByRole("heading", { name: "As observers see it · phone" })).toBeVisible();
		await expect(main(page)).toContainText("Shows the variables as the library held them when it was last read.");
		await expect(main(page).getByRole("button", { name: "Read the library again", exact: true })).toBeVisible();

		await page.getByRole("button", { name: "Save template", exact: true }).click();
		await expect(page.getByText(`${name} is saved`, { exact: true })).toBeVisible();
		const saved = storedTemplate(name);
		expect(saved?.ids).toEqual([PARENT.id, PLAIN.id, CHILD.id]);
		await expect(page).toHaveURL(url => url.pathname === orgPath(`library/templates/${saved?.id}`));
		await expectAxeClean(page, "the template editor");

		await main(page).getByRole("button", { name: "Delete template", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: `Delete ${name}?` });
		await expect(dialog).toContainText("Forms already started from it keep their questions");
		await dialog.getByRole("button", { name: "Delete template", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === orgPath("library/templates"));
		expect(storedTemplate(name)).toBeNull();
	});

	test("a stale save keeps the edits on screen, and Reload shows the latest", async ({ page }) => {
		const name = `Synthetic stale ${run}`;
		const templateId = id(60);
		putTemplate({ id: templateId, name, description: "First words.", variableIds: [PLAIN.id] });
		await page.goto(orgPath(`library/templates/${templateId}`));
		const description = page.getByLabel(/^Description/);
		await expect(description).toHaveValue("First words.");
		await description.fill("My unsaved words.");

		// Another owner saves first, through the API with the ETag they read.
		const org = manifest().organizationId;
		const theirs = await api<{ etag: string }>("admin", "GET", `/v1/orgs/${org}/library/templates/${templateId}`);
		await api(
			"admin",
			"PUT",
			`/v1/orgs/${org}/library/templates/${templateId}`,
			{ name, description: "Changed by an admin.", round: "standard", variable_ids: [PLAIN.id] },
			theirs.etag
		);

		await page.getByRole("button", { name: "Save changes", exact: true }).click();
		await expect(main(page)).toContainText(
			"Nothing was saved. This template changed since you opened it. Reload to see the latest."
		);
		await expect(description).toHaveValue("My unsaved words.");
		await main(page).getByRole("button", { name: "Reload", exact: true }).click();
		await expect(description).toHaveValue("Changed by an admin.");
		expect(storedTemplate(name)?.revision).toBe(2);
	});

	test("a save whose answer was lost is read back, found saved, and never sent twice", async ({ page }) => {
		const name = `Synthetic lost ${run}`;
		const templateId = id(61);
		putTemplate({ id: templateId, name, description: "", variableIds: [PLAIN.id] });
		await page.goto(orgPath(`library/templates/${templateId}`));
		await page.getByLabel(/^Description/).fill("Saved although the answer was lost.");
		let lost = 0;
		await page.route(
			url => url.pathname === orgPath(`library/templates/${templateId}`),
			async route => {
				const request = route.request();
				if (request.method() !== "POST" || !request.headers()["next-action"] || lost > 0)
					return route.fallback();
				lost += 1;
				// The save reaches the API and lands; its answer never reaches the page.
				await route.fetch();
				await route.abort("connectionreset");
			}
		);
		await page.getByRole("button", { name: "Save changes", exact: true }).click();
		await expect(page.getByText(`${name} is saved`, { exact: true })).toBeVisible();
		expect(lost).toBe(1);
		const stored = storedTemplate(name);
		expect(stored?.revision).toBe(2);
		await expect(page.getByRole("status").filter({ hasText: "All changes saved" })).toBeVisible();
	});

	test("after a create that answered while more was typed, Reload opens the saved template's latest version", async ({
		page
	}) => {
		const name = `Synthetic typed ${run}`;
		await page.goto(orgPath("library/templates/new"));
		await page.getByLabel("Name", { exact: true }).fill(name);
		await addFromLibrary(page, [PLAIN.id], "Add 1 variable");

		// The create lands, and its answer is held until more has been typed.
		let release = () => {};
		const held = new Promise<void>(resolve => {
			release = resolve;
		});
		let caught = false;
		await page.route(
			url => url.pathname === orgPath("library/templates/new"),
			async route => {
				const request = route.request();
				if (request.method() !== "POST" || !request.headers()["next-action"] || caught) return route.fallback();
				caught = true;
				const response = await route.fetch();
				await held;
				await route.fulfill({ response });
			}
		);
		await page.getByRole("button", { name: "Save template", exact: true }).click();
		await expect.poll(() => storedTemplate(name)?.id ?? null).not.toBeNull();
		await page.getByLabel(/^Description/).fill("Typed while it saved.");
		release();
		await expect(
			page.getByText("What you changed while it saved is still here. Save changes to keep it.", { exact: true })
		).toBeVisible();
		await expect(page).toHaveURL(url => url.pathname === orgPath("library/templates/new"));

		// Another owner changes it first; the next save here is stale, and Reload shows theirs.
		const created = storedTemplate(name);
		const org = manifest().organizationId;
		const theirs = await api<{ etag: string }>("admin", "GET", `/v1/orgs/${org}/library/templates/${created?.id}`);
		await api(
			"admin",
			"PUT",
			`/v1/orgs/${org}/library/templates/${created?.id}`,
			{ name, description: "Changed by an admin.", round: "standard", variable_ids: [PLAIN.id] },
			theirs.etag
		);
		await page.getByRole("button", { name: "Save changes", exact: true }).click();
		await expect(main(page)).toContainText("This template changed since you opened it. Reload to see the latest.");
		await main(page).getByRole("button", { name: "Reload", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === orgPath(`library/templates/${created?.id}`));
		await expect(page.getByLabel(/^Description/)).toHaveValue("Changed by an admin.");
	});

	test("a save that is never answered does not keep the owner from leaving", async ({ page }) => {
		const name = `Synthetic stalled ${run}`;
		const templateId = id(62);
		putTemplate({ id: templateId, name, description: "", variableIds: [PLAIN.id] });
		await page.goto(orgPath(`library/templates/${templateId}`));
		await page.getByLabel(/^Description/).fill("Never answered.");
		// The save is sent and its answer never comes.
		await page.route(
			url => url.pathname === orgPath(`library/templates/${templateId}`),
			async route => {
				const request = route.request();
				if (request.method() === "POST" && request.headers()["next-action"]) return;
				await route.fallback();
			}
		);
		await page.getByRole("button", { name: "Save changes", exact: true }).click();
		await expect(main(page).getByRole("button", { name: /^Saving/ })).toBeVisible();
		await main(page).getByRole("link", { name: "Form templates", exact: true }).click();
		const leave = page.getByRole("dialog", { name: "Leave this page?" });
		await expect(leave).toContainText("Your save is still on its way, and may go through after you leave.");
		await leave.getByRole("button", { name: "Leave this page", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === orgPath("library/templates"));
		await expect(templatesIsland(page)).toBeVisible();
	});

	test("a template delete that is never answered can be closed, and the page left", async ({ page }) => {
		const name = `Synthetic delete stall ${run}`;
		const templateId = id(64);
		putTemplate({ id: templateId, name, description: "", variableIds: [PLAIN.id] });
		await page.goto(orgPath(`library/templates/${templateId}`));
		await holdActions(page, orgPath(`library/templates/${templateId}`));
		await main(page).getByRole("button", { name: "Delete template", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: `Delete ${name}?` });
		await dialog.getByRole("button", { name: "Delete template", exact: true }).click();
		await expect(dialog).toContainText("The delete is on its way. You can close this, but it may still go through");
		await dialog.getByRole("button", { name: "Close", exact: true }).click();
		await expect(dialog).toBeHidden();
		await main(page).getByRole("link", { name: "Form templates", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === orgPath("library/templates"));
		expect(storedTemplate(name)).not.toBeNull();
	});

	test("a variable delete that is never answered can be closed, and the page left", async ({ page }) => {
		await page.goto(orgPath(`library/variables/${SAME.id}`));
		await holdActions(page, orgPath(`library/variables/${SAME.id}`));
		await main(page).getByRole("button", { name: "Delete variable", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: `Delete ${SAME.code}?` });
		await dialog.getByRole("button", { name: "Delete variable", exact: true }).click();
		await expect(dialog).toContainText("The delete is on its way. You can close this, but it may still go through");
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await main(page).getByRole("link", { name: "Library", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === orgPath("library"));
	});

	test("a variable a template lists names it in its usage and cannot be deleted", async ({ page }) => {
		await page.goto(orgPath(`library/variables/${PARENT.id}`));
		const usage = page.getByRole("region", { name: "Usage" });
		await expect(usage).toContainText("Listed in 1 form template");
		await expect(usage.getByRole("link", { name: LISTED.name })).toHaveAttribute(
			"href",
			orgPath(`library/templates/${LISTED.id}`)
		);
		await main(page).getByRole("button", { name: "Delete variable", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: `Delete ${PARENT.code}?` });
		await expect(dialog).toContainText("Remove it from these templates first.");
		await expect(dialog.getByRole("link", { name: LISTED.name })).toBeVisible();
		await expect(dialog.getByRole("button", { name: "Delete variable" })).toHaveCount(0);
	});

	test("a variable change that would break a template is refused, naming the template", async ({ page }) => {
		await page.goto(orgPath(`library/variables/${PLAIN.id}`));
		await expect(
			page.getByRole("region", { name: "Usage" }).getByRole("link", { name: COLUMNS.name })
		).toBeVisible();
		await page.getByLabel(/^Data column/).fill("Child_AgeRange");
		await page.getByRole("button", { name: "Save changes", exact: true }).click();
		const refusal = main(page).getByRole("alert").filter({ hasText: "Nothing was saved." });
		await expect(refusal).toContainText("This change would break what other variables or templates need.");
		await expect(refusal).toContainText(
			"A form template that lists it would hold two variables on one data column."
		);
		await expect(refusal.getByRole("link", { name: COLUMNS.name })).toHaveAttribute(
			"href",
			orgPath(`library/templates/${COLUMNS.id}`)
		);
		await expect(page.getByLabel(/^Data column/)).toHaveValue("Child_AgeRange");
		const [[column] = []] = sql(
			`SELECT settings->>'exportColumn' FROM fieldmaps.library_variables WHERE id = '${checkedUuid(PLAIN.id)}'`
		);
		expect(column).toBe(PLAIN.column);
	});

	test("the editor's panel sits beside the list at 1024 px", async ({ page }) => {
		await page.setViewportSize({ width: 1024, height: 768 });
		await page.goto(orgPath(`library/templates/${LISTED.id}`));
		await main(page).getByRole("button", { name: "Add from library", exact: true }).click();
		const panel = page.getByRole("region", { name: "Library", exact: true });
		await expect(panel).toBeVisible();
		await expect(variableList(page)).toBeVisible();
		await expectAxeClean(page, "the template editor with the library panel at 1024");
	});
});

test.describe("another organization's owner", () => {
	test.use({ storageState: authFile("other-owner") });

	test("an organization with no templates of its own, and no Universal ones yet, says so", async ({ page }) => {
		await page.goto(`/o/${SEED.otherOrgSlug}/library/templates`);
		await expect(templatesIsland(page)).toContainText("No form templates yet");
		await expect(templatesIsland(page).getByRole("link", { name: "New template" })).toBeVisible();
	});
});

test.describe("a project manager", () => {
	test.use({ storageState: authFile("manager") });

	test("reads a template page with its variables in order and a preview, and may start a form", async ({ page }) => {
		await page.goto(projectPath(`library/templates/${LISTED.id}`));
		await expect(page.getByRole("heading", { level: 1, name: LISTED.name })).toBeVisible();
		await expect(variableList(page).getByRole("listitem")).toHaveText([
			new RegExp(PARENT.label),
			new RegExp(CHILD.label)
		]);
		await expect(page.getByRole("heading", { name: "As observers see it · phone" })).toBeVisible();
		await expect(main(page)).toContainText("Organization templates are changed in the organization library");
		await expect(main(page).getByRole("link", { name: "Start a form from this" })).toHaveAttribute(
			"href",
			projectPath(`forms?template=${LISTED.id}`)
		);
		await expect(main(page).getByRole("button", { name: /^Move|^Remove/ })).toHaveCount(0);
		await expectAxeClean(page, "a project's template page");
	});

	test("starts a form from a template, then one after a variable edit: the first keeps its copy, the second is current", async ({
		page
	}) => {
		const first = `synth-tpl-a-${run}`;
		const second = `synth-tpl-b-${run}`;
		await page.goto(projectPath("library/templates"));
		await templatesIsland(page)
			.getByRole("link", { name: `Start a form from this: ${LISTED.name}` })
			.click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("forms"));
		const dialog = page.getByRole("dialog", { name: "New form" });
		await expect(dialog.getByRole("radio", { name: LISTED.name })).toBeChecked();
		await expect(dialog.getByRole("radio", { name: "Blank" })).toBeVisible();
		let sentBody = "";
		await page.route(
			url => url.pathname === projectPath("forms"),
			async route => {
				if (route.request().method() === "POST" && route.request().headers()["next-action"])
					sentBody = route.request().postData() ?? "";
				await route.fallback();
			}
		);
		await dialog.getByLabel("Form name").fill(`Synthetic template form A ${run}`);
		await dialog.getByLabel("Form Code").fill(first);
		await dialog.getByRole("button", { name: "Create form", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath(`forms/versions/${first}-v1`));
		expect(sentBody).toContain(LISTED.id);
		expect(sentBody).not.toContain("questions");
		const questions = page.getByRole("list", { name: "Questions in this version" });
		await expect(questions.getByRole("listitem")).toHaveText([new RegExp(PARENT.label), new RegExp(CHILD.label)]);
		await expect(page.getByRole("group", { name: "Library source" })).toContainText(PARENT.code);
		expect(draftLabels(first)).toEqual([PARENT.label, CHILD.label]);

		// An owner changes the child's wording in the library.
		const org = manifest().organizationId;
		const variable = await api<{ etag: string; group: string; section: string; settings: Record<string, unknown> }>(
			"owner",
			"GET",
			`/v1/orgs/${org}/library/variables/${CHILD.id}`
		);
		const edited = `${CHILD.label} (reworded)`;
		await api(
			"owner",
			"PUT",
			`/v1/orgs/${org}/library/variables/${CHILD.id}`,
			{ group: variable.group, section: variable.section, settings: { ...variable.settings, label: edited } },
			variable.etag
		);

		await page.goto(projectPath("forms"));
		await main(page).getByRole("button", { name: "New form", exact: true }).click();
		const again = page.getByRole("dialog", { name: "New form" });
		await again.getByRole("radio", { name: LISTED.name }).check();
		await again.getByLabel("Form name").fill(`Synthetic template form B ${run}`);
		await again.getByLabel("Form Code").fill(second);
		await again.getByRole("button", { name: "Create form", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath(`forms/versions/${second}-v1`));
		expect(draftLabels(second)).toEqual([PARENT.label, edited]);
		expect(draftLabels(first)).toEqual([PARENT.label, CHILD.label]);
	});

	test("Blank still starts a form, and the dialog is clean", async ({ page }) => {
		const code = `synth-blank-${run}`;
		await page.goto(projectPath("forms"));
		await main(page).getByRole("button", { name: "New form", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "New form" });
		await expect(dialog).toContainText("Behaviour");
		await expectAxeClean(page, "the New form dialog");
		await dialog.getByRole("radio", { name: "Blank" }).check();
		await dialog.getByLabel("Form name").fill(`Synthetic blank ${run}`);
		await dialog.getByLabel("Form Code").fill(code);
		await dialog.getByRole("button", { name: "Create form", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath(`forms/versions/${code}-v1`));
		expect(draftLabels(code)).toEqual(["Notes"]);
	});
});

test.describe("a project viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("browses and previews templates, with no way to start a form or change one", async ({ page }) => {
		await page.goto(projectPath("library/templates"));
		const island = templatesIsland(page);
		await expect(island.getByRole("link", { name: LISTED.name })).toBeVisible();
		await expect(island.getByRole("link", { name: /Start a form from this/ })).toHaveCount(0);
		await expect(island.getByRole("link", { name: "New template" })).toHaveCount(0);
		await island.getByRole("link", { name: LISTED.name }).click();
		await expect(page.getByRole("heading", { level: 1, name: LISTED.name })).toBeVisible();
		await expect(page.getByRole("heading", { name: "As observers see it · phone" })).toBeVisible();
		await expect(main(page).getByRole("link", { name: "Start a form from this" })).toHaveCount(0);
		await expectAxeClean(page, "a viewer's template page");
	});
});
