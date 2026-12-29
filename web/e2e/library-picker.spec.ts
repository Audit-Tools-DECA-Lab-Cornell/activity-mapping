import { expect, type Locator, type Page, type Request, test } from "@playwright/test";

import type { RawDefinition, RawQuestion } from "@/features/forms/raw";
import { blankDefinition } from "@/features/forms/starter";
import { FORM_SCHEMA_VERSION } from "@/lib/forms/definition";

import { api } from "./support/api";
import { authFile } from "./support/auth";
import {
	checkedUuid,
	expectAxeClean,
	expectReads,
	putVariables,
	readsNow,
	removeVariables,
	sql,
	type SyntheticVariable,
	universalIdOf,
	universalSettingsOf
} from "./support/library";
import { manifest, projectPath, SEED } from "./support/manifest";

/**
 * Plan WEB-65: "Add from library" in the draft editor (LIBRARY-UI.md 5.1) and the copied question's source
 * line (5.2). From 1024 px the Library panel takes the place of Question settings and the collector view
 * beside the questions; below that it is a full-height sheet. Rows are ticked together and go through the
 * picker as one selection, so a parent two ticked rows need is copied once. Local stack only.
 *
 * Each test makes its own form, so the seeded form and its published version stay as they are; the one
 * this file publishes is retired again at the end. Four synthetic Project variables are written straight
 * into the local database for the run and removed after: one with a display rule and one whose options
 * follow another answer, both naming Universal PlayType1; a standalone Climate question, because no
 * Universal starter asks about a zone; and a standalone Social question that one test deletes. The other
 * copied variables are the Universal starters.
 *
 * Library reads are counted in the API's log (`listProjectLibraryVariables`): a draft without copies reads
 * the library when the panel first opens; a draft that shows a copied question reads it once per page to
 * link the copy's source; and a save of a draft that has or had copies reads it again for the usage counts.
 * A save whose reply was lost reads nothing; the next Save reads the draft back, then the library once.
 * Where a step must read nothing, the page is first shown to be interactive and every Server Action it sent
 * to have its reply, and the calls are counted as they leave the browser, so a read still on its way counts.
 */

const SOURCE = "Synthetic local acceptance row";
const id = (n: number) => `7e730000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RULE = { id: id(1), code: "SynthRule1", label: "Synthetic climbing height", column: "Synthetic_Climb_Height" };
const FOLLOWS = { id: id(2), code: "SynthFollow1", label: "Synthetic play subtype", column: "Synthetic_Play_Subtype" };
const SHADE = { id: id(3), code: "SynthShade1", label: "Synthetic shade conditions", column: "Synthetic_Shade" };
const GONE = { id: id(4), code: "SynthGone1", label: "Synthetic group size", column: "Synthetic_Group_Size" };
const BROKEN = id(9);
/** The weather question WEB-72 names, added only for the type-ahead tests: no seeded variable asks it. */
const WEATHER = { id: id(5), code: "Climate1", label: "What is the weather right now?", column: "Synthetic_Weather" };
/** The Universal parent both synthetic rules name. */
const PARENT = { code: "PlayType1", label: "Primary Play Type 1", column: "Play_Type_1" };
const RENAMED = "Play_Kind";

const INVENTORY_REASON =
	"A Climate question would leave this form asking only about a zone, so map packages would use it for the Inventory round instead. Start a separate form for the Inventory round.";
const ROUND_REASON =
	"Removing it would leave this form asking only about a zone, so map packages would use it for the Inventory round instead. Remove the questions in the Climate section first.";

function syntheticRows(): SyntheticVariable[] {
	const { organizationId, projectId } = manifest();
	const playType = universalIdOf(PARENT.code);
	return [
		{
			id: RULE.id,
			level: "project",
			organizationId,
			projectId,
			code: RULE.code,
			group: "Synthetic Play Details",
			section: "Play",
			settings: {
				label: RULE.label,
				exportColumn: RULE.column,
				kind: "one",
				options: [
					{ code: "low", label: "Low" },
					{ code: "high", label: "High" }
				],
				dependsOn: { kind: "equals", question: playType, option: "physical" },
				openedBy: "Shown because the play is physical",
				source: SOURCE
			}
		},
		{
			id: FOLLOWS.id,
			level: "project",
			organizationId,
			projectId,
			code: FOLLOWS.code,
			group: "Synthetic Play Details",
			section: "Play",
			settings: {
				label: FOLLOWS.label,
				exportColumn: FOLLOWS.column,
				kind: "one",
				dynamicFrom: {
					question: playType,
					sets: {
						physical: {
							code: "physical_kinds",
							exportColumn: FOLLOWS.column,
							label: "Physical",
							options: [
								{ code: "running", label: "Running" },
								{ code: "climbing", label: "Climbing" }
							]
						}
					}
				},
				source: SOURCE
			}
		},
		{
			id: SHADE.id,
			level: "project",
			organizationId,
			projectId,
			code: SHADE.code,
			group: "Synthetic Climate Conditions",
			section: "Climate",
			settings: {
				label: SHADE.label,
				exportColumn: SHADE.column,
				kind: "one",
				options: [
					{ code: "sun", label: "Full sun" },
					{ code: "shade", label: "Full shade" }
				],
				source: SOURCE
			}
		},
		goneRow()
	];
}

/** The Social variable the deletion test removes and puts back under the same identity. */
function goneRow(): SyntheticVariable {
	const { organizationId, projectId } = manifest();
	return {
		id: GONE.id,
		level: "project",
		organizationId,
		projectId,
		code: GONE.code,
		group: "Synthetic Social Details",
		section: "Social",
		settings: {
			label: GONE.label,
			exportColumn: GONE.column,
			kind: "one",
			options: [
				{ code: "alone", label: "Alone" },
				{ code: "group", label: "With others" }
			],
			source: SOURCE
		}
	};
}

/** A standalone Climate question asking about the weather, for "wether" to find. */
function weatherRow(): SyntheticVariable {
	const { organizationId, projectId } = manifest();
	return {
		id: WEATHER.id,
		level: "project",
		organizationId,
		projectId,
		code: WEATHER.code,
		group: "Synthetic Climate Conditions",
		section: "Climate",
		settings: {
			label: WEATHER.label,
			exportColumn: WEATHER.column,
			kind: "many",
			options: [
				{ code: "full_sun", label: "Full sun" },
				{ code: "light_rain", label: "Light rain" }
			],
			source: SOURCE
		}
	};
}

/** A project variable the API cannot send (no label): the whole project read fails while it is there. */
function brokenRow(): SyntheticVariable {
	const { organizationId, projectId } = manifest();
	return {
		id: BROKEN,
		level: "project",
		organizationId,
		projectId,
		code: "SynthBroken1",
		group: "Synthetic Broken",
		section: "Record",
		settings: { exportColumn: "Synthetic_Broken", kind: "text", source: SOURCE }
	};
}

test.beforeAll(() => putVariables(syntheticRows()));
test.afterAll(() => removeVariables([RULE.id, FOLLOWS.id, SHADE.id, GONE.id, BROKEN, WEATHER.id]));

type Stored = { etag: string; state: string; definition: RawDefinition };
const versions = () => `/v1/projects/${manifest().projectId}/form-versions`;
const stored = (version: string) => api<Stored>("manager", "GET", `${versions()}/${version}`);
const savedIds = async (version: string) => (await stored(version)).definition.questions.map(question => question.id);
const READS = "listProjectLibraryVariables";

/** A new form of its own, from the blank template: one Record question, Notes. Returns its draft's code. */
async function newDraft(name: string): Promise<string> {
	const code = `pick-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
	await api("manager", "POST", `/v1/projects/${manifest().projectId}/forms`, {
		code,
		name,
		schema_version: FORM_SCHEMA_VERSION,
		definition: blankDefinition(code, name)
	});
	return `${code}-v1`;
}

const editorPath = (version: string) => projectPath(`forms/versions/${version}`);

/**
 * How many of this project's forms have a saved version holding a copy of the variable: the count the API
 * serves as `used_in_forms` (drafts, published and retired versions alike; each form once).
 */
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

/**
 * How many of this project's forms have a published or retired version holding a copy of the variable: the
 * forms a viewer can open, so the count the API serves them as `used_in_forms`.
 */
function openFormsUsing(variableId: string): number {
	const project = checkedUuid(manifest().projectId);
	const variable = checkedUuid(variableId);
	const [[count = "0"] = []] = sql(
		`SELECT count(DISTINCT v.form_id) FROM fieldmaps.form_versions v
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.definition->'questions') = 'array'
			THEN v.definition->'questions' ELSE '[]'::jsonb END) q(value)
		WHERE v.schema_version = 3 AND v.project_id = '${project}' AND v.state IN ('published', 'retired')
		AND q.value->'librarySource'->>'variableId' = '${variable}'`
	);
	return Number(count);
}

/** The usage sentence the panel's details and the source line show (source.ts `usageText`). */
function usageSentence(count: number): string {
	if (count === 0) return "No saved form in this project uses it yet.";
	return count === 1 ? "Used in 1 saved form in this project." : `Used in ${count} saved forms in this project.`;
}

/** The count a usage sentence inside `scope` gives. */
async function usageIn(scope: Locator): Promise<number> {
	await expect(scope).toContainText(
		/Used in \d+ saved forms? in this project\.|No saved form in this project uses it yet\./
	);
	const text = await scope.innerText();
	if (text.includes(usageSentence(0))) return 0;
	const match = /Used in (\d+) saved forms? in this project\./.exec(text);
	if (!match) throw new Error(`No usage sentence in: ${text}`);
	return Number(match[1]);
}

const addQuestion = (page: Page) => page.getByRole("button", { name: "Add a question", exact: true });
const questionDialog = (page: Page) => page.getByRole("dialog", { name: "Add a question" });
const suggestionsOf = (dialog: Locator) => dialog.getByRole("listbox", { name: "From the library" });
const suggestion = (list: Locator, code: string) =>
	list.getByRole("option").filter({ has: list.page().getByText(code, { exact: true }) });
const opener = (page: Page) => page.getByRole("button", { name: "Add from library", exact: true });
/**
 * The opener as an element, for its state while the panel is open: the sheet hides the page behind it from
 * the accessibility tree, so a role query would not find it then.
 */
const openerElement = (page: Page) => page.locator("main button", { hasText: "Add from library" });
/**
 * The selected question's Question ID, read inside the main landmark: just after a load, Next.js can still hold a
 * hidden, streamed copy of the page outside main, and a page-wide label lookup would match both.
 */
const questionIdField = (page: Page) => page.getByRole("main").getByLabel("Question ID", { exact: true });
const questionList = (page: Page) => page.getByRole("list", { name: "Questions in this version" });
const questionRows = (page: Page) => questionList(page).locator(":scope > li");
const saveButton = (page: Page) => page.getByRole("button", { name: "Save draft", exact: true });
const sourceOf = (page: Page) => page.getByRole("group", { name: "Library source" });

/** Whether this width shows the panel beside the questions (from 1024 px) rather than the sheet. */
const inline = (page: Page) => (page.viewportSize()?.width ?? 0) >= 1024;

/** The Library panel: a region beside the questions from 1024 px, a modal sheet below. */
function panelOf(page: Page): Locator {
	return inline(page)
		? page.getByRole("region", { name: "Library", exact: true })
		: page.getByRole("dialog", { name: "Library", exact: true });
}

/** A variable's row in the panel, by its identity. */
const rowOf = (panel: Locator, variableId: string) => panel.locator(`li[data-variable="${variableId}"]`);
/** A row's tick: only an available or ticked row has one. */
const boxOf = (panel: Locator, variableId: string) => rowOf(panel, variableId).getByRole("checkbox");
const addButton = (panel: Locator, label: string) => panel.getByRole("button", { name: label, exact: true });
/** "24 of 26 shown · 2 ticked". */
const shownStatus = (panel: Locator) => panel.getByRole("status").filter({ hasText: "shown" });

function words(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
}

/**
 * The source line, "From the Universal library · Age1 · edited in this form". When the code links to the
 * variable, the link carries ", open it in the library" for screen readers, so the pattern allows it.
 */
function sourceLine(level: string, code: string, ...marks: string[]): RegExp {
	return new RegExp(
		`${words(`From the ${level} library · ${code}`)}(?:,\\s+open it in the library)?${marks.map(mark => words(` · ${mark}`)).join("")}`
	);
}

/** The Library page's link to a variable's page: in its table row on wide screens, its card below 640 px. */
const libraryLink = (page: Page, variableId: string) =>
	page.locator(`a[href="${projectPath(`library/variables/${variableId}`)}"]:visible`);
/** The variable page's usage heading for a count (variable.ts `usageHeading`). */
const usageHeading = (count: number) =>
	count === 0
		? "No form in this project uses it"
		: `Used in ${count} ${count === 1 ? "form" : "forms"} in this project`;
/** The Library page's usage for a variable, "1 form" or "3 forms", never matched inside a longer number. */
const formsCount = (count: number) => new RegExp(`(?<![\\d,])${count} ${count === 1 ? "form" : "forms"}`);

const isAction = (request: Request) => request.method() === "POST" && request.headers()["next-action"] !== undefined;

/**
 * The Server Action calls the page sends from now on, counted as they leave the browser: on the editor a
 * library read is one, and only Save draft and its read-back are the others. `settled` waits until each
 * has its reply or failed, so the API has answered every read that was sent before its log is counted.
 */
function watchActions(page: Page) {
	let sent = 0;
	let open = 0;
	page.on("request", request => {
		if (!isAction(request)) return;
		sent += 1;
		open += 1;
	});
	const done = (request: Request) => {
		if (isAction(request)) open -= 1;
	};
	page.on("requestfinished", done);
	page.on("requestfailed", done);
	return {
		sent: () => sent,
		settled: () => expect.poll(() => open, { message: "Server Actions still on their way" }).toBe(0)
	};
}

/**
 * Waits until the page is interactive. The collector view's Device switch answers only once React has
 * hydrated the page, and React runs that first render's effects before it answers a press, so a library
 * read the load asked for has been sent by then. A press before hydration does nothing, so it is pressed
 * until it answers. Leaves the phone view chosen.
 */
async function interactive(page: Page) {
	const device = page.getByRole("radiogroup", { name: "Device", exact: true });
	const heading = page.getByRole("heading", { name: /^As observers see it · / });
	await expect(async () => {
		await device.getByRole("radio", { name: "Tablet", exact: true }).click();
		await expect(heading).toHaveText(/· tablet$/, { timeout: 1_000 });
	}).toPass({ timeout: 30_000 });
	await device.getByRole("radio", { name: "Phone", exact: true }).click();
	await expect(heading).toHaveText(/· phone$/);
}

/** Every Server Action's reply is lost after the server has it (action-failures.spec.ts). */
async function loseReplies(page: Page) {
	await page.route("**/*", async route => {
		if (!isAction(route.request())) return route.continue();
		await route.fetch();
		await route.abort("failed");
	});
}

async function saveDraft(page: Page) {
	await saveButton(page).click();
	// Wait for the editor to have the save's reply: until then it still counts the copies as unsaved, and
	// leaving asks first.
	await expect(saveButton(page)).toHaveAccessibleDescription("All changes saved.");
}

/** Presses Tab until `target` has focus, so the test proves the keyboard reaches it. */
async function tabTo(page: Page, target: Locator, most = 30) {
	for (let step = 0; step < most; step += 1) {
		if (await target.evaluate(element => element === document.activeElement)) return;
		await page.keyboard.press("Tab");
	}
	await expect(target, "reached with Tab").toBeFocused();
}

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
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		`${what} fits the width`
	).toBe(true);
}

test.describe("a project manager", () => {
	test.use({ storageState: authFile("manager") });

	test("adds tagged Age1, links its source with the saved usage, refuses Age2, and saves, reloads and publishes the copy", async ({
		page
	}) => {
		test.setTimeout(240_000);
		const age1 = universalIdOf("Age1");
		const age2 = universalIdOf("Age2");
		const settings = universalSettingsOf("Age1");
		const version = await newDraft("Library copy acceptance");
		const actions = watchActions(page);
		const before = readsNow(READS);

		await page.goto(editorPath(version));
		await expect(opener(page)).toBeVisible();
		await expect(page.getByRole("button", { name: "Add a question", exact: true })).toBeVisible();
		// A draft with no copied question reads the library only when the panel first opens. Once the page is
		// interactive, a read its load asked for would have been sent: none was.
		await interactive(page);
		await actions.settled();
		expect(actions.sent(), "Server Actions before the panel opens").toBe(0);
		await expectReads(READS, before, 0);

		await opener(page).click();
		const library = panelOf(page);
		await expect(library).toBeVisible();
		await expect(boxOf(library, age1)).toBeVisible();
		await expectReads(READS, before, 1);

		// Dependent variables can be ticked; each says which parent it brings.
		await expect(boxOf(library, RULE.id)).toBeVisible();
		await expect(rowOf(library, RULE.id)).toContainText(`Also adds ${PARENT.code}, needed for its display rule`);
		await expect(boxOf(library, FOLLOWS.id)).toBeVisible();
		await expect(rowOf(library, FOLLOWS.id)).toContainText(
			`Also adds ${PARENT.code}, needed for its answer options`
		);
		// Nothing is ticked yet, and Add says why it is off.
		await expect(addButton(library, "Add questions")).toBeDisabled();
		await expect(addButton(library, "Add questions")).toHaveAccessibleDescription(
			"Tick the variables to add first."
		);

		// Search narrows the list; a row's details show what the copy will be and how many saved forms use it.
		await library.getByRole("searchbox", { name: "Search variables" }).fill("age");
		await expect(rowOf(library, age2)).toBeVisible();
		await expect(rowOf(library, universalIdOf("Clothing1"))).toHaveCount(0);
		await boxOf(library, age1).check();
		await expect(shownStatus(library)).toContainText("1 ticked");
		await library.getByRole("button", { name: "Details for Age1" }).click();
		await expect(rowOf(library, age1)).toContainText(
			"Becomes question Child_AgeRange in the Child section, a copy of this wording and these settings. Later changes to the library do not change it."
		);
		await expect(rowOf(library, age1)).toContainText("age_0_2");
		const usedBefore = await usageIn(rowOf(library, age1));
		expect(usedBefore, "the panel shows the API's count of saved forms").toBe(savedFormsUsing(age1));
		await noSidewaysScroll(page, "the editor with the library open");
		await expectAxeClean(page, "the library panel with Age1 ticked");

		await addButton(library, "Add 1 question").click();
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(opener(page)).toHaveAttribute("aria-expanded", "false");
		await expect(page.getByText("Age1 added from the library").first()).toBeVisible();
		// The copy is the first question (Child comes before Record), selected and unsaved.
		await expect(questionRows(page).first()).toContainText(String(settings.label));
		await expect(page.getByLabel("Question Text", { exact: true })).toHaveValue(String(settings.label));
		await expect(questionIdField(page)).toHaveValue("Child_AgeRange");
		await expect(page.getByRole("button", { name: "Remove question", exact: true })).toBeVisible();

		// The source line links to the variable through the same read. Its usage counts saved forms only, so
		// the copy just added does not change it.
		const source = sourceOf(page);
		await expect(source).toContainText(sourceLine("Universal", "Age1"));
		await expect(source.getByRole("link", { name: /^Age1\b/ })).toHaveAttribute(
			"href",
			projectPath(`library/variables/${age1}`)
		);
		await expect(source).toContainText(
			`${usageSentence(usedBefore)} Saved forms only; edits here count once saved.`
		);
		await expect(source).not.toContainText("edited in this form");
		await expectReads(READS, before, 1);

		// Age2 now shares a data column with the copy; Age1 is in the form by its source tag.
		await opener(page).click();
		await expect(rowOf(library, age1)).toContainText("In this form · Question 01");
		await expect(boxOf(library, age1)).toHaveCount(0);
		await expect(rowOf(library, age2)).toContainText(
			"Cannot be added. Uses the same data column as Age1 in this form. Remove Age1 first."
		);
		await expect(boxOf(library, age2)).toHaveCount(0);
		await expectReads(READS, before, 1);
		await page.keyboard.press("Escape");
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();

		// Save preserves schema-3 source identity alongside free-text provenance.
		await saveButton(page).click();
		await expect.poll(() => savedIds(version)).toEqual(["Child_AgeRange", "notes"]);
		const saved = await stored(version);
		const copy = saved.definition.questions[0] as RawQuestion;
		expect(copy).toMatchObject({
			id: "Child_AgeRange",
			code: "Age1",
			exportColumn: "Child_AgeRange",
			act: "Child",
			label: settings.label,
			hint: settings.hint,
			kind: settings.kind,
			options: settings.options,
			source: settings.source
		});
		for (const key of ["dependsOn", "dynamicFrom", "openedBy"])
			expect(Object.keys(copy), `the copy has no ${key}`).not.toContain(key);
		expect(copy.librarySource).toMatchObject({
			variableId: age1,
			level: "universal",
			code: "Age1",
			copiedRevision: 1,
			edited: false
		});
		expect(Number.isNaN(Date.parse(copy.librarySource!.copiedAt))).toBe(false);
		await expect(saveButton(page)).toHaveAccessibleDescription("All changes saved.");

		// The save reads the library again, and the count now includes this form: it comes from the API.
		await expect(source).toContainText(usageSentence(usedBefore + 1));
		await expectReads(READS, before, 2);
		expect(savedFormsUsing(age1), "the API's count matches the saved forms").toBe(usedBefore + 1);

		// Reload retains provenance. Showing the copy reads the library once for this page. Removal still ends
		// at reload.
		await page.reload();
		await questionList(page)
			.locator("button[data-question-select]")
			.filter({ hasText: String(settings.label) })
			.click();
		await expect(questionIdField(page)).toHaveValue("Child_AgeRange");
		await expect(source).toContainText(sourceLine("Universal", "Age1"));
		await expect(source).toContainText(usageSentence(usedBefore + 1));
		await expect(page.getByRole("button", { name: "Remove question", exact: true })).toHaveCount(0);
		await expectReads(READS, before, 3);
		await expectAxeClean(page, "a saved copy's source line");

		// The code opens the variable's page, which reads the library once for itself, with the same count.
		await source.getByRole("link", { name: /^Age1\b/ }).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath(`library/variables/${age1}`));
		await expect(page.getByRole("region", { name: "Settings" })).toContainText("Child_AgeRange");
		await expect(page.getByRole("region", { name: "Usage" })).toContainText(usageHeading(usedBefore + 1));
		await expectReads(READS, before, 4);

		// A stale save keeps the unsaved copy on screen, writes nothing, and reads nothing.
		await page.goto(editorPath(version));
		await expect(source).toContainText(sourceLine("Universal", "Age1"));
		await expectReads(READS, before, 5);
		await opener(page).click();
		await boxOf(panelOf(page), universalIdOf("Clothing1")).check();
		await addButton(panelOf(page), "Add 1 question").click();
		await expect(panelOf(page)).toHaveCount(0);
		const elsewhere = await stored(version);
		await api(
			"manager",
			"PUT",
			`${versions()}/${version}`,
			{
				schema_version: FORM_SCHEMA_VERSION,
				definition: {
					...elsewhere.definition,
					questions: elsewhere.definition.questions.map(question =>
						question.id === "notes" ? { ...question, label: "Notes, reworded in another tab" } : question
					)
				}
			},
			elsewhere.etag
		);
		const sentBeforeConflict = actions.sent();
		await saveButton(page).click();
		await expect(page.getByText(/This draft changed\. Reload and review the latest draft/).first()).toBeVisible();
		await expect(page.getByText("Your unsaved edits are still here.", { exact: false })).toBeVisible();
		await expect(questionList(page)).toContainText("Target Child Clothing Color/Description");
		const afterConflict = (await stored(version)).definition;
		expect(afterConflict.questions.map(question => question.id)).toEqual(["Child_AgeRange", "notes"]);
		expect(afterConflict.questions[1]?.label).toBe("Notes, reworded in another tab");
		// Only the refused save was sent: a conflict reads neither the draft back nor the library.
		await actions.settled();
		expect(actions.sent() - sentBeforeConflict, "Server Actions for the refused save").toBe(1);
		await expectReads(READS, before, 5);

		// Publish the saved draft: the copy goes out like any other question.
		page.once("dialog", leaving => void leaving.accept());
		await page.reload();
		await expect(questionList(page)).not.toContainText("Target Child Clothing Color/Description");
		await page.getByRole("link", { name: "Publish", exact: true }).first().click();
		await expect(page).toHaveURL(url => url.pathname === projectPath(`forms/versions/${version}/publish`));
		await page.getByRole("checkbox").first().check();
		await page.getByRole("button", { name: /^Publish\b/ }).click();
		await expect.poll(async () => (await stored(version)).state, { timeout: 30_000 }).toBe("published");
		expect((await stored(version)).definition.questions[0]).toEqual(copy);

		// Leave the project's published forms as they were for the specs after this one.
		await api("manager", "POST", `${versions()}/${version}/retire`);
		await expect.poll(async () => (await stored(version)).state).toBe("retired");
		// A version that is not a draft offers no way to add questions, from the library or otherwise. Its copy
		// still says where it came from.
		await page.goto(editorPath(version));
		// Read inside the main landmark: while the page streams in, a hidden copy of its content can sit outside it.
		await expect(
			page.getByRole("main").getByText("A retired version cannot change.", { exact: false })
		).toBeVisible();
		await expect(opener(page)).toHaveCount(0);
		await expect(source).toContainText(sourceLine("Universal", "Age1"));
	});

	test("the usage count catches up once after a save whose reply was lost, and again after a save that removes the copy", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const age1 = universalIdOf("Age1");
		const version = await newDraft("Library usage acceptance");
		const actions = watchActions(page);
		const before = readsNow(READS);
		await page.goto(editorPath(version));
		await opener(page).click();
		const library = panelOf(page);
		await boxOf(library, age1).check();
		await library.getByRole("button", { name: "Details for Age1" }).click();
		const usedBefore = await usageIn(rowOf(library, age1));
		expect(usedBefore, "the panel shows the API's count of saved forms").toBe(savedFormsUsing(age1));
		await addButton(library, "Add 1 question").click();
		await expect(library).toHaveCount(0);
		const source = sourceOf(page);
		await expect(source).toContainText(usageSentence(usedBefore));
		await expectReads(READS, before, 1);

		// The save's reply is lost after the API has it. The page cannot know the copy was saved, so it keeps
		// the edits, does not say nothing was saved, and reads nothing for counts it cannot know changed.
		await loseReplies(page);
		let sent = actions.sent();
		await saveButton(page).click();
		await expect(page.getByText("could not confirm the save", { exact: false })).toBeVisible();
		await expect(page.getByRole("main")).not.toContainText("Nothing was saved");
		await expect(page.getByText("Unsaved changes")).toBeVisible();
		await expect
			.poll(() => savedIds(version), { message: "the API did save it" })
			.toEqual(["Child_AgeRange", "notes"]);
		await expect(source).toContainText(usageSentence(usedBefore));
		await actions.settled();
		expect(actions.sent() - sent, "Server Actions for the lost save").toBe(1);
		await expectReads(READS, before, 1);
		await page.unroute("**/*");

		// The next Save is refused, since the page still holds the etag from before. It reads the draft back,
		// finds the copy it sent, and then reads the library once: the count now includes this form.
		sent = actions.sent();
		await saveButton(page).click();
		await expect(page.getByText("Your earlier save went through.", { exact: true })).toBeVisible();
		await expect(page.getByText("Unsaved changes")).toHaveCount(0);
		await expect(page.getByText(/This draft changed\./)).toHaveCount(0);
		await expect(source).toContainText(usageSentence(usedBefore + 1));
		await expect(source).toContainText(sourceLine("Universal", "Age1"));
		await actions.settled();
		expect(actions.sent() - sent, "the refused save, its read-back and one library read").toBe(3);
		await expectReads(READS, before, 2);
		expect(savedFormsUsing(age1), "the API's count matches the saved forms").toBe(usedBefore + 1);

		// The copy was added on this page, so it can still be removed. The draft saved last had it, so saving
		// without it reads the counts again, and they go back down.
		await page.getByRole("button", { name: "Remove question", exact: true }).click();
		await expect(questionRows(page)).toHaveCount(1);
		sent = actions.sent();
		await saveDraft(page);
		expect(await savedIds(version)).toEqual(["notes"]);
		expect(savedFormsUsing(age1), "no saved version of this form has the copy").toBe(usedBefore);
		await actions.settled();
		expect(actions.sent() - sent, "the save and one library read").toBe(2);
		await expectReads(READS, before, 3);

		// The panel shows the new count without reading again, and Age1 can be ticked again.
		sent = actions.sent();
		await opener(page).click();
		await library.getByRole("button", { name: "Details for Age1" }).click();
		await expect(rowOf(library, age1)).toContainText(usageSentence(usedBefore));
		await expect(boxOf(library, age1)).toBeVisible();
		await actions.settled();
		expect(actions.sent() - sent, "Server Actions for opening the panel again").toBe(0);
		await expectReads(READS, before, 3);
		await page.keyboard.press("Escape");
		await expect(library).toHaveCount(0);

		// The Library page reads it for itself and gives the same count.
		await page.goto(projectPath("library"));
		await expect(page.locator("tr:visible, li:visible").filter({ has: libraryLink(page, age1) })).toContainText(
			formsCount(usedBefore)
		);
		await expectReads(READS, before, 4);
	});

	test("two ticked variables that need the same parent add it once, before both, and count it once", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const playType = universalIdOf(PARENT.code);
		const version = await newDraft("Library shared parent acceptance");
		const before = readsNow(READS);
		await page.goto(editorPath(version));
		await opener(page).click();
		const library = panelOf(page);

		await boxOf(library, RULE.id).check();
		await expect(addButton(library, "Add 2 questions")).toBeEnabled();
		await expect(library.getByRole("list", { name: "Also added" })).toContainText(
			`Also adds ${PARENT.code}, needed by ${RULE.code}.`
		);
		await boxOf(library, FOLLOWS.id).check();
		await expect(shownStatus(library)).toContainText("2 ticked");
		// The parent both need is counted once: two ticks, three questions.
		await expect(addButton(library, "Add 3 questions")).toBeEnabled();
		// The ticked rows are named in the library's order.
		await expect(library.getByRole("list", { name: "Also added" })).toHaveText(
			`Also adds ${PARENT.code}, needed by ${FOLLOWS.code} and ${RULE.code}.`
		);
		await expect(boxOf(library, playType)).not.toBeChecked();

		await addButton(library, "Add 3 questions").click();
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(page.getByText("3 questions added from the library").first()).toBeVisible();
		// The parent comes first, once; the two that need it follow it; the first added question is selected.
		await expect(questionRows(page)).toHaveText([
			new RegExp(PARENT.label),
			new RegExp(FOLLOWS.label),
			new RegExp(RULE.label),
			/Notes/
		]);
		await expect(questionIdField(page)).toHaveValue(PARENT.column);
		await expect(sourceOf(page)).toContainText(sourceLine("Universal", PARENT.code));
		await expectReads(READS, before, 1);

		await saveDraft(page);
		expect(await savedIds(version)).toEqual([PARENT.column, FOLLOWS.column, RULE.column, "notes"]);
		const questions = (await stored(version)).definition.questions;
		expect(questions.filter(question => question.librarySource?.variableId === playType)).toHaveLength(1);
		expect(questions[0]).toMatchObject({
			code: PARENT.code,
			librarySource: { variableId: playType, level: "universal", code: PARENT.code, edited: false }
		});
		expect(questions[1]).toMatchObject({
			code: FOLLOWS.code,
			dynamicFrom: { question: PARENT.column },
			librarySource: { variableId: FOLLOWS.id, level: "project", code: FOLLOWS.code, edited: false }
		});
		expect(questions[2]).toMatchObject({
			code: RULE.code,
			dependsOn: { kind: "equals", question: PARENT.column, option: "physical" },
			openedBy: "Shown because the play is physical",
			librarySource: { variableId: RULE.id, level: "project", code: RULE.code, edited: false }
		});
		// The save reads the library again for the usage counts.
		await expectReads(READS, before, 2);
	});

	test("three ticked variables in two sections, one bringing its parent, add four questions in section order", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const age1 = universalIdOf("Age1");
		const clothing = universalIdOf("Clothing1");
		const playType = universalIdOf(PARENT.code);
		const ageCopy = universalSettingsOf("Age1");
		const clothingCopy = universalSettingsOf("Clothing1");
		const version = await newDraft("Library three ticks acceptance");
		await page.goto(editorPath(version));
		await opener(page).click();
		const library = panelOf(page);

		// Two Child rows and a Play row that needs PlayType1.
		await boxOf(library, age1).check();
		await boxOf(library, clothing).check();
		await boxOf(library, RULE.id).check();
		await expect(shownStatus(library)).toContainText("3 ticked");
		// Three ticks, four questions: the parent no row ticked is counted too.
		await expect(addButton(library, "Add 4 questions")).toBeEnabled();
		// The footer notes only that parent, and only the ticked row that needs it.
		const also = library.getByRole("list", { name: "Also added" });
		await expect(also.getByRole("listitem")).toHaveCount(1);
		await expect(also).toContainText(PARENT.code);
		await expect(also).toContainText(RULE.code);
		for (const code of ["Age1", "Clothing1"]) await expect(also).not.toContainText(code);
		await expect(boxOf(library, playType)).not.toBeChecked();

		await addButton(library, "Add 4 questions").click();
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(page.getByText("4 questions added from the library").first()).toBeVisible();
		// Each copy lands in its own section (Child, then Play, then Record); the parent comes before the row
		// that needs it; the first added question is selected.
		await expect(questionRows(page)).toHaveText([
			new RegExp(words(String(ageCopy.label))),
			new RegExp(words(String(clothingCopy.label))),
			new RegExp(PARENT.label),
			new RegExp(RULE.label),
			/Notes/
		]);
		await expect(questionIdField(page)).toHaveValue(String(ageCopy.exportColumn));
		await expect(sourceOf(page)).toContainText(sourceLine("Universal", "Age1"));

		await saveDraft(page);
		expect(await savedIds(version)).toEqual([
			String(ageCopy.exportColumn),
			String(clothingCopy.exportColumn),
			PARENT.column,
			RULE.column,
			"notes"
		]);
		const questions = (await stored(version)).definition.questions;
		expect(questions.map(question => question.librarySource?.variableId)).toEqual([
			age1,
			clothing,
			playType,
			RULE.id,
			undefined
		]);
		expect(questions[3]).toMatchObject({
			dependsOn: { kind: "equals", question: PARENT.column, option: "physical" }
		});
	});

	test("a parent copy that lost the answer a rule needs blocks the variables that need it", async ({ page }) => {
		test.setTimeout(120_000);
		const playType = universalIdOf(PARENT.code);
		const version = await newDraft("Library changed parent acceptance");
		await page.goto(editorPath(version));
		await opener(page).click();
		await boxOf(panelOf(page), playType).check();
		await addButton(panelOf(page), "Add 1 question").click();
		await expect(panelOf(page)).toHaveCount(0);
		await expect(questionIdField(page)).toHaveValue(PARENT.column);

		// Take the Physical answer out of this form's copy.
		const first = page.getByRole("textbox", { name: "Options: option 1", exact: true });
		await expect(first).toHaveValue("Physical");
		await page.getByRole("button", { name: "Remove options option 1", exact: true }).click();
		await expect(first).toHaveValue("Exploratory");
		await expect(sourceOf(page)).toContainText(sourceLine("Universal", PARENT.code, "edited in this form"));

		await opener(page).click();
		const library = panelOf(page);
		await expect(rowOf(library, playType)).toContainText("In this form · Question 01");
		// The display rule: blocked in the design's words, before it is added, so the draft stays savable. A new
		// answer typed into the copy would get a code of its own, so the way back is the library's copy: this one
		// was added on this page, so it can be removed.
		const back = "Remove that question first. This variable then adds it again from the library.";
		await expect(rowOf(library, RULE.id)).toContainText(
			`Cannot be added. Its display rule needs the answer “Physical” on ${PARENT.label}, which this form's copy no longer has. ${back}`
		);
		await expect(boxOf(library, RULE.id)).toHaveCount(0);
		// The answer options follow the same answer: blocked too, in the same words.
		await expect(rowOf(library, FOLLOWS.id)).toContainText(
			`Cannot be added. Its answer options need the answer “Physical” on ${PARENT.label}, which this form's copy no longer has. ${back}`
		);
		await expect(boxOf(library, FOLLOWS.id)).toHaveCount(0);
		await expectAxeClean(page, "variables blocked by a changed parent");

		await page.keyboard.press("Escape");
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(questionRows(page)).toHaveCount(2);
	});

	test("a renamed parent copy still counts: the variables that need it join it and name its new ID", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const playType = universalIdOf(PARENT.code);
		const version = await newDraft("Library renamed parent acceptance");
		await page.goto(editorPath(version));
		await opener(page).click();
		await boxOf(panelOf(page), playType).check();
		await addButton(panelOf(page), "Add 1 question").click();
		await expect(panelOf(page)).toHaveCount(0);

		await page.getByRole("button", { name: "Edit ID", exact: true }).click();
		await questionIdField(page).fill(RENAMED);
		await page.getByRole("button", { name: "Apply ID", exact: true }).click();
		await expect(questionIdField(page)).toHaveValue(RENAMED);
		await expect(sourceOf(page)).toContainText(sourceLine("Universal", PARENT.code, "edited in this form"));

		await opener(page).click();
		const library = panelOf(page);
		// In the form by its source tag, whatever its ID.
		await expect(rowOf(library, playType)).toContainText("In this form · Question 01");
		for (const variable of [RULE, FOLLOWS]) {
			await expect(boxOf(library, variable.id)).toBeVisible();
			await expect(rowOf(library, variable.id)).not.toContainText("Also adds");
		}
		await boxOf(library, RULE.id).check();
		await boxOf(library, FOLLOWS.id).check();
		await expect(addButton(library, "Add 2 questions")).toBeEnabled();
		await expect(library.getByRole("list", { name: "Also added" })).toHaveCount(0);
		await addButton(library, "Add 2 questions").click();
		await expect(library).toHaveCount(0);
		await expect(page.getByText("2 questions added from the library").first()).toBeVisible();

		await saveDraft(page);
		expect(await savedIds(version)).toEqual([RENAMED, FOLLOWS.column, RULE.column, "notes"]);
		const questions = (await stored(version)).definition.questions;
		expect(questions[0]).toMatchObject({
			id: RENAMED,
			code: PARENT.code,
			exportColumn: RENAMED,
			librarySource: { variableId: playType, code: PARENT.code, edited: true }
		});
		expect(questions.filter(question => question.librarySource?.variableId === playType)).toHaveLength(1);
		expect(questions[1]).toMatchObject({ code: FOLLOWS.code, dynamicFrom: { question: RENAMED } });
		expect(questions[2]).toMatchObject({
			code: RULE.code,
			dependsOn: { kind: "equals", question: RENAMED, option: "physical" }
		});
	});

	test("cancelling the library preserves the pending Question ID and collector review answers", async ({ page }) => {
		await page.goto(editorPath(await newDraft("Library editor state acceptance")));
		const preview = page.getByRole("region", { name: "Collector view", exact: true });
		await preview.getByRole("textbox", { name: "Notes" }).fill("Still reviewing this answer");
		await preview.getByRole("button", { name: "Review", exact: true }).click();
		await expect(preview).toContainText("Review · before saving");
		const id = questionIdField(page);
		await page.getByRole("button", { name: "Edit ID", exact: true }).click();
		await id.fill("Pending_notes");
		await opener(page).click();
		await panelOf(page).getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(opener(page)).toBeFocused();
		await expect.soft(id).toHaveValue("Pending_notes", { timeout: 2000 });
		await expect(preview).toContainText("Review · before saving", { timeout: 2000 });
		await expect(preview).toContainText("Still reviewing this answer");
	});

	test("an older source address opens the variable's page, and a row's link opens the same page", async ({
		page
	}) => {
		const age1 = universalIdOf("Age1");
		await page.goto(projectPath(`library?variable=${age1}`));
		await expect(page).toHaveURL(url => url.pathname === projectPath(`library/variables/${age1}`));
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Child Age range");
		await page.goto(projectPath("library"));
		await page.getByRole("searchbox").fill("Clothing");
		await expect(page).toHaveURL(url => url.searchParams.get("q") === "Clothing");
		await page.getByRole("searchbox").fill("");
		await libraryLink(page, age1).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath(`library/variables/${age1}`));
	});

	test("ticking two variables on one data column blocks the second; Cancel and Escape discard the ticks", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const age1 = universalIdOf("Age1");
		const age2 = universalIdOf("Age2");
		const clothing = universalIdOf("Clothing1");
		const version = await newDraft("Library cancel acceptance");
		await page.goto(editorPath(version));
		await opener(page).click();
		let library = panelOf(page);

		await boxOf(library, age1).check();
		await expect(rowOf(library, age2)).toContainText(
			"Cannot be added. Uses the same data column as Age1, which you ticked. Untick Age1 first."
		);
		await expect(boxOf(library, age2)).toHaveCount(0);
		// Unticking Age1 frees Age2 again.
		await boxOf(library, age1).uncheck();
		await expect(boxOf(library, age2)).toBeVisible();
		await expect(rowOf(library, age2)).not.toContainText("Cannot be added.");
		await boxOf(library, age1).check();
		await boxOf(library, clothing).check();
		await expect(shownStatus(library)).toContainText("2 ticked");
		await expect(addButton(library, "Add 2 questions")).toBeEnabled();

		await library.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(opener(page)).toHaveAttribute("aria-expanded", "false");
		await expect(questionRows(page)).toHaveCount(1);
		await expect(saveButton(page)).toHaveAccessibleDescription("No changes since the last save.");

		// Reopened, nothing is ticked.
		await opener(page).click();
		library = panelOf(page);
		await expect(boxOf(library, age1)).not.toBeChecked();
		await expect(boxOf(library, clothing)).not.toBeChecked();
		await expect(boxOf(library, age2)).toBeVisible();
		await expect(shownStatus(library)).not.toContainText("ticked");
		await expect(addButton(library, "Add questions")).toBeDisabled();
		await expect(openerElement(page)).toHaveAttribute("aria-expanded", "true");
		await expect(openerElement(page)).toHaveAttribute("aria-controls", /.+/);

		await boxOf(library, age2).check();
		await page.keyboard.press("Escape");
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(questionRows(page)).toHaveCount(1);
		expect(await savedIds(version)).toEqual(["notes"]);
	});

	test("works from the keyboard: Enter opens, Tab reaches the search, Space ticks, Enter folds a group, Escape closes", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const age1 = universalIdOf("Age1");
		const version = await newDraft("Library keyboard acceptance");
		await page.goto(editorPath(version));

		await opener(page).focus();
		await page.keyboard.press("Enter");
		const library = panelOf(page);
		const search = library.getByRole("searchbox", { name: "Search variables" });
		await expect(search).toBeVisible();
		await expect(openerElement(page)).toHaveAttribute("aria-expanded", "true");
		// Focus moves into the panel: to its heading beside the questions, to its first control in the sheet.
		if (inline(page)) await expect(library.getByRole("heading", { name: "Library", exact: true })).toBeFocused();
		else await expect(library.getByRole("button", { name: "Close the library", exact: true })).toBeFocused();

		await tabTo(page, search);
		await page.keyboard.type("Age1");
		await expect(rowOf(library, universalIdOf("Age2"))).toHaveCount(0);
		await expect(rowOf(library, age1)).toBeVisible();

		const box = boxOf(library, age1);
		await tabTo(page, box);
		await page.keyboard.press("Space");
		await expect(box).toBeChecked();
		await expect(shownStatus(library)).toContainText("1 ticked");
		await expect(addButton(library, "Add 1 question")).toBeEnabled();

		// The group heading is the control just before the row.
		const group = library.getByRole("button", { name: /^Target Child Details\b/ });
		await page.keyboard.press("Shift+Tab");
		await expect(group).toBeFocused();
		await expect(group).toHaveAttribute("aria-expanded", "true");
		await page.keyboard.press("Enter");
		await expect(group).toHaveAttribute("aria-expanded", "false");
		await expect(box).toBeHidden();
		await page.keyboard.press("Enter");
		await expect(group).toHaveAttribute("aria-expanded", "true");
		await expect(box).toBeChecked();

		await page.keyboard.press("Escape");
		await expect(library).toHaveCount(0);
		await expect(opener(page)).toBeFocused();
		await expect(questionRows(page)).toHaveCount(1);
	});

	test("the panel sits beside the questions from 1024 px and is a full-height sheet below that, axe-clean in Day and Dusk", async ({
		page,
		isMobile
	}) => {
		test.setTimeout(240_000);
		// No entrance animation, so axe reads settled colours.
		await page.emulateMedia({ reducedMotion: "reduce" });
		const version = await newDraft("Library layout acceptance");
		// 1023 px is the widest window that gets the sheet: a breakpoint moved down would put the panel inline there.
		const sizes = isMobile
			? [page.viewportSize()!]
			: [page.viewportSize()!, { width: 1024, height: 768 }, { width: 1023, height: 768 }];
		await page.goto(editorPath(version));
		// Each test has its own browser context, so the stored theme ends with this test.
		for (const size of sizes) {
			await page.setViewportSize(size);
			for (const theme of ["day", "dusk"] as const) {
				const where = `${size.width} px in ${theme === "day" ? "Day" : "Dusk"}`;
				await showTheme(page, theme);
				await expect(page.getByRole("region", { name: "Question settings" })).toBeVisible();
				await opener(page).click();
				const library = panelOf(page);
				await expect(boxOf(library, RULE.id)).toBeVisible();
				if (inline(page)) {
					// The panel takes the place of the settings and the collector view; the questions stay in sight.
					await expect(page.getByRole("region", { name: "Question settings" })).toHaveCount(0);
					await expect(page.getByRole("region", { name: "Collector view" })).toHaveCount(0);
					await expect(questionList(page)).toBeVisible();
					const list = (await questionList(page).boundingBox())!;
					const beside = (await library.boundingBox())!;
					expect(beside.x, `the panel is right of the questions at ${where}`).toBeGreaterThanOrEqual(
						list.x + list.width
					);
					expect(beside.y, `the panel is level with the questions at ${where}`).toBeLessThan(
						list.y + list.height
					);
				} else {
					const frame = (await library.boundingBox())!;
					expect(Math.round(frame.height), `the sheet is the full height at ${where}`).toBe(size.height);
					// From 768 px the sheet keeps a readable width at the side; below that it is the whole screen.
					if (size.width < 768)
						expect(Math.round(frame.width), "the sheet is the full width").toBe(size.width);
					// The editor stays behind the sheet, hidden from the page while it is open, not replaced by it.
					await expect(
						page.getByRole("region", { name: "Library", exact: true, includeHidden: true })
					).toHaveCount(0);
					await expect(
						page.getByRole("region", { name: "Question settings", includeHidden: true })
					).toHaveCount(1);
				}
				await boxOf(library, RULE.id).check();
				await expect(library.getByRole("list", { name: "Also added" })).toContainText(
					`Also adds ${PARENT.code}, needed by ${RULE.code}.`
				);
				await expect(addButton(library, "Add 2 questions")).toBeEnabled();
				await noSidewaysScroll(page, `the editor with the library open at ${where}`);
				await expectAxeClean(page, `the open library at ${where}`);

				await library.getByRole("button", { name: "Close the library", exact: true }).click();
				await expect(library).toHaveCount(0);
				await expect(opener(page)).toBeFocused();
			}
		}
	});

	test("a copy whose variable was deleted says so without a link, and a failed read is never taken for a deletion", async ({
		page
	}) => {
		test.setTimeout(240_000);
		// An earlier project's run of this test may have left the variable out; it is back under its identity.
		putVariables([goneRow()]);
		const version = await newDraft("Library source acceptance");
		await page.goto(editorPath(version));
		await opener(page).click();
		await boxOf(panelOf(page), GONE.id).check();
		await addButton(panelOf(page), "Add 1 question").click();
		await expect(panelOf(page)).toHaveCount(0);
		const source = sourceOf(page);
		const link = source.getByRole("link", { name: new RegExp(`^${GONE.code}\\b`) });
		await expect(source).toContainText(sourceLine("Project", GONE.code));
		await expect(link).toHaveAttribute("href", projectPath(`library/variables/${GONE.id}`));
		await saveDraft(page);
		expect(await savedIds(version)).toEqual([GONE.column, "notes"]);

		// Deleted from the library: the saved words stay, without a link or a usage count.
		removeVariables([GONE.id]);
		await page.reload();
		await expect(questionIdField(page)).toHaveValue(GONE.column);
		await expect(source).toContainText(sourceLine("Project", GONE.code, "no longer in the library"));
		await expect(source.getByRole("link")).toHaveCount(0);
		await expect(source).not.toContainText("Used in");
		await expect(source).not.toContainText("Couldn't check");
		await source.getByRole("button", { name: "About this copy", exact: true }).click();
		await expect(source).toContainText("No longer in this project's library");
		await expectAxeClean(page, "a copy whose variable is no longer in the library");
		// Nothing changed the stored source.
		expect((await stored(version)).definition.questions[0]?.librarySource).toMatchObject({
			variableId: GONE.id,
			level: "project",
			code: GONE.code,
			edited: false
		});

		// A read that fails says it could not check, keeps the saved words and offers Try again; it never says
		// the variable is gone.
		putVariables([brokenRow()]);
		try {
			await page.reload();
			await expect(source).toContainText(
				"Couldn't check the library, so this copy is not linked to its variable."
			);
			await expect(source).toContainText(sourceLine("Project", GONE.code));
			await expect(source).not.toContainText("no longer in the library");
			await expect(source.getByRole("link")).toHaveCount(0);
			await expectAxeClean(page, "a source line whose read failed");
		} finally {
			removeVariables([BROKEN]);
		}

		// The variable is back under the same identity: Try again links the copy to it again.
		putVariables([goneRow()]);
		await source.getByRole("button", { name: "Try again", exact: true }).click();
		await expect(link).toHaveAttribute("href", projectPath(`library/variables/${GONE.id}`));
		await expect(source).not.toContainText("no longer in the library");
		await expect(source).not.toContainText("Couldn't check");
		await expect(source).toContainText(/Used in \d+ saved forms? in this project\./);
		const counted = await usageIn(source);
		expect(counted, "the source line shows the API's count of saved forms").toBe(savedFormsUsing(GONE.id));

		// The read again after a save fails. The variable is still known, so the copy stays linked; only its
		// count could not be checked. It never says the variable is gone, and never shows the count from before.
		putVariables([brokenRow()]);
		try {
			await page.getByLabel(/^Instructions to Observers/).fill("Count everyone in the group");
			await saveDraft(page);
			await expect(source).toContainText("Couldn't check how many saved forms use it now.");
			await expect(source).toContainText(sourceLine("Project", GONE.code, "edited in this form"));
			await expect(link).toHaveAttribute("href", projectPath(`library/variables/${GONE.id}`));
			await expect(source).not.toContainText("no longer in the library");
			await expect(source).not.toContainText("Couldn't check the library");
			await expect(source).not.toContainText("Used in");
			await expectAxeClean(page, "a source line whose count could not be checked after a save");
		} finally {
			removeVariables([BROKEN]);
		}

		// Try again reads it again and brings the count back.
		await source.getByRole("button", { name: "Try again", exact: true }).click();
		await expect(source).toContainText(usageSentence(counted));
		await expect(source).not.toContainText("Couldn't check");
		await expect(link).toHaveAttribute("href", projectPath(`library/variables/${GONE.id}`));
		expect((await stored(version)).definition.questions[0]?.librarySource).toMatchObject({
			variableId: GONE.id,
			edited: true
		});
	});

	test("a copy added on this page can be removed before saving, never so the round changes, and a failed read can be tried again", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const version = await newDraft("Library picker failure acceptance");
		await page.goto(editorPath(version));

		// Unsaved wording typed before the panel opens.
		await page.getByLabel("Question Text", { exact: true }).fill("Notes typed before the library failed");

		// A malformed project variable makes the library read fail for this one open.
		putVariables([brokenRow()]);
		const library = panelOf(page);
		try {
			await opener(page).click();
			await expect(library.getByRole("heading", { name: "Couldn't load the library." })).toBeVisible();
			await expect(library.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
			await expect(library.getByRole("searchbox")).toHaveCount(0);
			await expectAxeClean(page, "the panel's failed read");
		} finally {
			removeVariables([BROKEN]);
		}
		await library.getByRole("button", { name: "Try again", exact: true }).click();
		await boxOf(library, universalIdOf("Topography1")).check();
		await addButton(library, "Add 1 question").click();
		await expect(library).toHaveCount(0);

		// The typed wording survived the failure, and the copy landed in its own section.
		const list = questionList(page);
		await expect(list).toContainText("Notes typed before the library failed");
		await expect(questionIdField(page)).toHaveValue("Topography");

		// A Climate copy can join a form about play events. The play question then cannot leave first: the form
		// would ask only about a zone, which map packages use for the Inventory round. The other order is fine.
		const preview = page.getByRole("region", { name: "Collector view", exact: true });
		await expect(preview).toContainText("Standard round");
		await opener(page).click();
		await boxOf(library, SHADE.id).check();
		await addButton(library, "Add 1 question").click();
		await expect(library).toHaveCount(0);
		await expect(questionIdField(page)).toHaveValue(SHADE.column);
		const choose = (label: string) =>
			list.locator("button[data-question-select]").filter({ hasText: label }).click();
		const remove = page.getByRole("button", { name: "Remove question", exact: true });
		await choose("Topography");
		await expect(questionIdField(page)).toHaveValue("Topography");
		await expect(page.getByRole("main").getByText(`Cannot be removed now. ${ROUND_REASON}`)).toBeVisible();
		await expect(remove).toHaveCount(0);
		await expectAxeClean(page, "a copy that cannot be removed yet");

		await choose(SHADE.label);
		await remove.click();
		await expect(list).not.toContainText(SHADE.label);
		await choose("Topography");
		await remove.click();
		await expect(list).not.toContainText("Topography");
		await expect(questionRows(page)).toHaveCount(1);
		await expect(preview).toContainText("Standard round");
		await noSidewaysScroll(page, "the editor");
	});

	test("Add a question suggests library variables as the wording is typed: wether finds Climate1, a choice adds it, and blocked ones say why", async ({
		page
	}) => {
		test.setTimeout(180_000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		putVariables([weatherRow()]);
		try {
			const version = await newDraft("Library type-ahead acceptance");
			const before = readsNow(READS);
			await page.goto(editorPath(version));
			await interactive(page);
			await expectReads(READS, before, 0);

			// Opening the dialog reads the library once, so suggestions are ready by the time a word is typed.
			await addQuestion(page).click();
			const dialog = questionDialog(page);
			const wording = dialog.getByRole("combobox", { name: "Question Text" });
			await expectReads(READS, before, 1);
			await wording.pressSequentially("wether");
			// Typing is never held up: every letter is in the field.
			await expect(wording).toHaveValue("wether");
			const list = suggestionsOf(dialog);
			await expect(list).toBeVisible();
			await expect(wording).toHaveAttribute("aria-expanded", "true");
			await expect(suggestion(list, WEATHER.code)).toContainText(WEATHER.label);
			await expect(dialog.getByRole("status")).toHaveText(/library variables? match/);
			await expectAxeClean(page, "Add a question with suggestions");

			// The draft asks only for notes, so a Climate question alone would make it an Inventory form: the
			// suggestion stays in the list, says why, and choosing it adds nothing.
			await expect(suggestion(list, WEATHER.code)).toContainText(`Cannot be added. ${INVENTORY_REASON}`);
			await expect(suggestion(list, WEATHER.code)).toHaveAttribute("aria-disabled", "true");
			// Playwright will not click an option marked disabled; a person can, and the keyboard can choose it.
			await wording.press("ArrowDown");
			await wording.press("Enter");
			await expect(dialog.getByRole("alert")).toHaveText(`${WEATHER.code} cannot be added. ${INVENTORY_REASON}`);

			// A question typed in full finds Age1; a click adds it as "Add from library" does.
			await wording.fill("What is the child's age range?");
			await expect(suggestion(list, "Age1")).toBeVisible();
			await suggestion(list, "Age1").click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByText("Age1 added from the library").first()).toBeVisible();
			await expect(questionIdField(page)).toHaveValue("Child_AgeRange");
			await expect(questionRows(page)).toHaveCount(2);

			// With a question about the child in the form, Climate1 can join it. The arrow keys move through the
			// list while focus stays in the field; Enter adds the highlighted variable.
			await addQuestion(page).click();
			await wording.pressSequentially("wether");
			await expect(suggestion(list, WEATHER.code)).not.toHaveAttribute("aria-disabled", "true");
			await wording.press("ArrowDown");
			await expect(wording).toBeFocused();
			await expect(wording).toHaveAttribute("aria-activedescendant", /.+/);
			await expect(suggestion(list, WEATHER.code)).toHaveAttribute("aria-selected", "true");
			await wording.press("Enter");
			await expect(dialog).toHaveCount(0);
			await expect(page.getByText(`${WEATHER.code} added from the library`).first()).toBeVisible();
			await expect(questionIdField(page)).toHaveValue(WEATHER.column);
			await expect(sourceOf(page)).toBeVisible();
			await expect(questionRows(page)).toHaveCount(3);

			// The copy is in the form now: its suggestion says where, and choosing it adds nothing.
			await addQuestion(page).click();
			await wording.fill("wether");
			await expect(suggestion(list, WEATHER.code)).toContainText(/In this form · Question \d\d/);
			await expect(suggestion(list, WEATHER.code)).toHaveAttribute("aria-disabled", "true");
			await suggestion(list, WEATHER.code).click({ force: true });
			await expect(dialog.getByRole("alert")).toHaveText(
				new RegExp(`^${WEATHER.code} is in this form already, as question \\d\\d\\.$`)
			);

			// Age2 shares Age1's data column, so it stays in the list and says why instead of adding.
			await wording.fill("age range");
			await expect(suggestion(list, "Age2")).toContainText(
				"Cannot be added. Uses the same data column as Age1 in this form. Remove Age1 first."
			);
			// Age1 was picked in this browser and Age2 was not, so Age1 ranks first among the equal matches.
			await expect(list.getByRole("option").first()).toContainText("Age1");
			await suggestion(list, "Age2").click({ force: true });
			await expect(dialog.getByRole("alert")).toContainText("Age2 cannot be added.");
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			// Choosing the suggestions that could not be added added nothing.
			await expect(questionRows(page)).toHaveCount(3);
			// Saved first, so the reload that applies Dusk does not ask about leaving.
			await saveDraft(page);
			await showTheme(page, "dusk");
			await addQuestion(page).click();
			await wording.fill("age range");
			await expect(suggestion(list, "Age2")).toBeVisible();
			await expectAxeClean(page, "Add a question with a blocked suggestion in Dusk");

			// Without a highlighted suggestion, Enter adds a new question with the typed wording as before.
			await wording.fill("Synthetic notes about the weather");
			await wording.press("Enter");
			await expect(dialog).toHaveCount(0);
			await expect(questionRows(page)).toHaveCount(4);
			await expect(questionList(page)).toContainText("Synthetic notes about the weather");
			await noSidewaysScroll(page, "the editor after the type-ahead");
		} finally {
			removeVariables([WEATHER.id]);
		}
	});

	test("Add a question shows no suggestions when the library could not be read, and still adds a question", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const version = await newDraft("Library type-ahead failure acceptance");
		await page.goto(editorPath(version));
		await interactive(page);
		putVariables([brokenRow()]);
		const dialog = questionDialog(page);
		try {
			await addQuestion(page).click();
			const wording = dialog.getByRole("combobox", { name: "Question Text" });
			await wording.pressSequentially("Child age range");
			await expect(wording).toHaveValue("Child age range");
			await expect(wording).toHaveAttribute("aria-expanded", "false");
			await expect(dialog.getByRole("listbox")).toHaveCount(0);
		} finally {
			removeVariables([BROKEN]);
		}
		await dialog.getByRole("button", { name: "Add question", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(questionList(page)).toContainText("Child age range");
	});
});

test.describe("a project viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("sees a published version read-only, with no way to add from the library and no library read", async ({
		page
	}) => {
		// A viewer cannot open a draft at all; the published version is the editor screen they can reach. Its
		// one question is not a copy, so nothing reads the library.
		const actions = watchActions(page);
		const before = readsNow(READS);
		await page.goto(projectPath(`forms/versions/${SEED.form.published}`));
		await expect(
			page
				.getByRole("main")
				.getByText("A published version cannot change. Only project managers can start a new draft.")
		).toBeVisible();
		await expect(opener(page)).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Add a question", exact: true })).toHaveCount(0);
		await expect(sourceOf(page)).toHaveCount(0);
		// Once the page is interactive, a read its load asked for would have been sent: none was.
		await interactive(page);
		await actions.settled();
		expect(actions.sent(), "Server Actions on a version without copies").toBe(0);
		await expectReads(READS, before, 0);
	});

	test("sees a published copy linked to its variable, counted among the forms they can open, after one library read", async ({
		page,
		browser
	}) => {
		test.setTimeout(240_000);
		const age1 = universalIdOf("Age1");
		// A manager adds Age1 from the library and saves; the version is then published as reviewed.
		const version = await newDraft("Library viewer source acceptance");
		const manager = await browser.newContext({ storageState: authFile("manager") });
		try {
			const editor = await manager.newPage();
			await editor.goto(editorPath(version));
			await opener(editor).click();
			await boxOf(panelOf(editor), age1).check();
			await addButton(panelOf(editor), "Add 1 question").click();
			await expect(panelOf(editor)).toHaveCount(0);
			await saveDraft(editor);
		} finally {
			await manager.close();
		}
		const draft = await stored(version);
		expect(draft.definition.questions[0]?.librarySource?.variableId).toBe(age1);
		await api("manager", "POST", `${versions()}/${version}/publish`, undefined, draft.etag);
		await expect.poll(async () => (await stored(version)).state).toBe("published");
		try {
			const actions = watchActions(page);
			const before = readsNow(READS);
			await page.goto(editorPath(version));
			await expect(
				page
					.getByRole("main")
					.getByText("A published version cannot change. Only project managers can start a new draft.")
			).toBeVisible();
			await expect(opener(page)).toHaveCount(0);
			// The copy is the selected question: its source links to Age1 by identity, and the count is the
			// viewer's, since drafts are not theirs to open.
			const source = sourceOf(page);
			await expect(source).toContainText(sourceLine("Universal", "Age1"));
			await expect(source.getByRole("link", { name: /^Age1\b/ })).toHaveAttribute(
				"href",
				projectPath(`library/variables/${age1}`)
			);
			const open = openFormsUsing(age1);
			expect(open, "this form's published version is among them").toBeGreaterThanOrEqual(1);
			await expect(source).toContainText(
				open === 1
					? "Used in 1 form you can open in this project."
					: `Used in ${open} forms you can open in this project.`
			);
			await expect(source).not.toContainText(/saved forms? in this project|edits here count/);
			await expectAxeClean(page, "a viewer's source line");
			await interactive(page);
			await actions.settled();
			expect(actions.sent(), "Server Actions for the source line").toBe(1);
			await expectReads(READS, before, 1);
		} finally {
			// Leave the project's published forms as they were for the specs after this one.
			await api("manager", "POST", `${versions()}/${version}/retire`);
		}
	});
});
