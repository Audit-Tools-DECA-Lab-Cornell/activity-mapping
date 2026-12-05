import { expect, type Locator, type Page, test } from "@playwright/test";

import type { RawDefinition, RawQuestion } from "../src/features/forms/raw";
import { blankDefinition } from "../src/features/forms/starter";
import { FORM_SCHEMA_VERSION } from "../src/lib/forms/definition";
import { api } from "./support/api";
import { authFile } from "./support/auth";
import {
	expectAxeClean,
	expectReads,
	putVariables,
	readsNow,
	removeVariables,
	type SyntheticVariable,
	universalIdOf,
	universalSettingsOf
} from "./support/library";
import { manifest, projectPath, SEED } from "./support/manifest";

/**
 * Plan WEB-73: "Add from library" in the draft editor copies one standalone variable into a current-schema draft
 * (LIBRARY-UI.md 5.1, limited). Local stack only.
 *
 * Each test makes its own form, so the seeded form and its published version stay as they are; the one
 * this file publishes is retired again at the end. Three synthetic Project variables are written straight
 * into the local database for the run and removed after: one with a display rule and one whose options
 * follow another answer, both naming Universal PlayType1, and a standalone Climate question, because no
 * Universal starter asks about a zone. The other copied variables are the Universal starters.
 */

const SOURCE = "Synthetic local acceptance row";
const id = (n: number) => `7e730000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RULE = { id: id(1), code: "SynthRule1", label: "Synthetic climbing height" };
const FOLLOWS = { id: id(2), code: "SynthFollow1", label: "Synthetic play subtype" };
const SHADE = { id: id(3), code: "SynthShade1", label: "Synthetic shade conditions" };
const BROKEN = id(9);

const RULE_REASON =
	"Shown when PlayType1 (Primary Play Type 1) is “Physical”. A variable with a display rule needs the variable its rule names in the form too, and adding the two together is not available yet.";
const FOLLOWS_REASON =
	"Its options follow the answer to PlayType1 (Primary Play Type 1). A variable like this needs that variable in the form too, and adding the two together is not available yet.";
const SHARED_COLUMN =
	"Question 01, “Child Age range”, already uses the data column Child_AgeRange. Two questions in a form cannot share a data column.";
const ROUND_REASON =
	"Removing it would leave this form asking only about a zone, so map packages would use it for the Inventory round instead. Remove the questions in the Climate section first.";

function syntheticRows(): SyntheticVariable[] {
	const { organizationId, projectId } = manifest();
	const playType = universalIdOf("PlayType1");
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
				exportColumn: "Synthetic_Climb_Height",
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
				exportColumn: "Synthetic_Play_Subtype",
				kind: "one",
				dynamicFrom: {
					question: playType,
					sets: {
						physical: {
							code: "physical_kinds",
							exportColumn: "Synthetic_Play_Subtype",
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
				exportColumn: "Synthetic_Shade",
				kind: "one",
				options: [
					{ code: "sun", label: "Full sun" },
					{ code: "shade", label: "Full shade" }
				],
				source: SOURCE
			}
		}
	];
}

test.beforeAll(() => putVariables(syntheticRows()));
test.afterAll(() => removeVariables([RULE.id, FOLLOWS.id, SHADE.id, BROKEN]));

type Stored = { etag: string; state: string; definition: RawDefinition };
const versions = () => `/v1/projects/${manifest().projectId}/form-versions`;
const stored = (version: string) => api<Stored>("manager", "GET", `${versions()}/${version}`);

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

const opener = (page: Page) => page.getByRole("button", { name: "Add from library", exact: true });
const picker = (page: Page) => page.getByRole("dialog", { name: "Add from library" });
const questionList = (page: Page) => page.getByRole("list", { name: "Questions in this version" });
/** A variable's row in the picker, by its code. */
const rowOf = (dialog: Locator, code: string) =>
	dialog
		.getByRole("list", { name: "Variables this project can use" })
		.locator(":scope > li")
		.filter({ has: dialog.page().getByText(code, { exact: true }) });

async function noSidewaysScroll(page: Page, what: string) {
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		`${what} fits the width`
	).toBe(true);
}

test.describe("a project manager", () => {
	test.use({ storageState: authFile("manager") });

	test("adds Age1 from the library, is refused Age2 and rule-bound rows, and saves, reloads and publishes the copy", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const age1 = universalSettingsOf("Age1");
		const version = await newDraft("Library copy acceptance");
		const before = readsNow("listProjectLibraryVariables");

		await page.goto(projectPath(`forms/versions/${version}`));
		await expect(opener(page)).toBeVisible();
		await expect(page.getByRole("button", { name: "Add a question", exact: true })).toBeVisible();
		// The editor reads the library only when the picker first opens.
		await expectReads("listProjectLibraryVariables", before, 0);

		await opener(page).click();
		const dialog = picker(page);
		const age1Radio = dialog.getByRole("radio", { name: /^Age1 Child Age range\b/ });
		await expect(age1Radio).toBeVisible();
		await expectReads("listProjectLibraryVariables", before, 1);

		// A display rule, or options that follow another answer: shown, explained, and not choosable.
		const rule = rowOf(dialog, RULE.code);
		await expect(rule).toContainText(`Cannot be added. ${RULE_REASON}`);
		await expect(rule.getByRole("radio")).toHaveCount(0);
		const follows = rowOf(dialog, FOLLOWS.code);
		await expect(follows).toContainText(`Cannot be added. ${FOLLOWS_REASON}`);
		await expect(follows.getByRole("radio")).toHaveCount(0);
		// Nothing is chosen yet, and Add says why it is off.
		await expect(dialog.getByRole("button", { name: "Add question" })).toBeDisabled();
		await expect(dialog).toContainText("Choose a variable to add first.");

		// Search narrows the list; choosing a row shows what the copy will be.
		await dialog.getByRole("searchbox", { name: "Search variables" }).fill("age");
		await expect(rowOf(dialog, "Age2")).toBeVisible();
		await expect(rowOf(dialog, "Clothing1")).toHaveCount(0);
		await age1Radio.check();
		await expect(rowOf(dialog, "Age1")).toContainText(
			"Adds question Child_AgeRange at the end of the Child section, with its own copy of this wording and these settings."
		);
		await expect(rowOf(dialog, "Age1")).toContainText("age_0_2");
		await noSidewaysScroll(page, "the picker");
		await expectAxeClean(page, "the library picker with Age1 chosen");

		await dialog.getByRole("button", { name: "Add Age1", exact: true }).click();
		await expect(dialog).toBeHidden();
		await expect(opener(page)).toBeFocused();
		await expect(page.getByText("Age1 added from the library").first()).toBeVisible();
		// The copy is the first question (Child comes before Record), selected and unsaved.
		await expect(questionList(page).locator(":scope > li").first()).toContainText(String(age1.label));
		await expect(page.getByLabel("Question Text", { exact: true })).toHaveValue(String(age1.label));
		await expect(page.getByLabel("Question ID", { exact: true })).toHaveValue("Child_AgeRange");
		await expect(page.getByRole("button", { name: "Remove question", exact: true })).toBeVisible();

		// The library is read once per editing session. Age2 now shares a data column with the copy.
		await opener(page).click();
		await expect(rowOf(dialog, "Age2")).toContainText(`Cannot be added. ${SHARED_COLUMN}`);
		await expect(rowOf(dialog, "Age2").getByRole("radio")).toHaveCount(0);
		await expect(rowOf(dialog, "Age1")).toContainText(`Cannot be added. ${SHARED_COLUMN}`);
		await expectReads("listProjectLibraryVariables", before, 1);
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await expect(opener(page)).toBeFocused();

		// Save: the draft holds the copy as an ordinary schema 2 question with free-text provenance.
		await page.getByRole("button", { name: "Save draft", exact: true }).click();
		await expect
			.poll(async () => (await stored(version)).definition.questions.map(question => question.id))
			.toEqual(["Child_AgeRange", "notes"]);
		const saved = await stored(version);
		const copy = saved.definition.questions[0] as RawQuestion;
		expect(copy).toMatchObject({
			id: "Child_AgeRange",
			code: "Age1",
			exportColumn: "Child_AgeRange",
			act: "Child",
			label: age1.label,
			hint: age1.hint,
			kind: age1.kind,
			options: age1.options,
			source: age1.source
		});
		for (const key of ["librarySource", "dependsOn", "dynamicFrom", "openedBy"])
			expect(Object.keys(copy), `the copy has no ${key}`).not.toContain(key);
		expect(JSON.stringify(saved.definition)).not.toContain("librarySource");

		// Reload: the copy stays. Nothing in the draft says it came from the library, so it is a question
		// like the form's others now and is not offered for removal. Wait for the editor to have the save's
		// reply too: until then it still counts the copy as unsaved, and leaving asks first.
		await expect(page.getByRole("button", { name: "Save draft", exact: true })).toHaveAccessibleDescription(
			"All changes saved."
		);
		await page.reload();
		await questionList(page)
			.locator("button[data-question-select]")
			.filter({ hasText: String(age1.label) })
			.click();
		await expect(page.getByLabel("Question ID", { exact: true })).toHaveValue("Child_AgeRange");
		await expect(page.getByRole("button", { name: "Remove question", exact: true })).toHaveCount(0);

		// A stale save keeps the unsaved copy on screen and writes nothing.
		await opener(page).click();
		await expectReads("listProjectLibraryVariables", before, 2);
		await dialog.getByRole("radio", { name: /^Clothing1 / }).check();
		await dialog.getByRole("button", { name: "Add Clothing1", exact: true }).click();
		await expect(dialog).toBeHidden();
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
		await page.getByRole("button", { name: "Save draft", exact: true }).click();
		await expect(page.getByText(/This draft changed\. Reload and review the latest draft/).first()).toBeVisible();
		await expect(page.getByText("Your unsaved edits are still here.", { exact: false })).toBeVisible();
		await expect(questionList(page)).toContainText("Target Child Clothing Color/Description");
		const afterConflict = (await stored(version)).definition;
		expect(afterConflict.questions.map(question => question.id)).toEqual(["Child_AgeRange", "notes"]);
		expect(afterConflict.questions[1]?.label).toBe("Notes, reworded in another tab");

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
		// A version that is not a draft offers no way to add questions, from the library or otherwise.
		await page.goto(projectPath(`forms/versions/${version}`));
		// Read inside the main landmark: while the page streams in, a hidden copy of its content can sit outside it.
		await expect(
			page.getByRole("main").getByText("A retired version cannot change.", { exact: false })
		).toBeVisible();
		await expect(opener(page)).toHaveCount(0);
	});

	test("a copy added on this page can be removed before saving, never so the round changes, and a failed read can be tried again", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const version = await newDraft("Library picker failure acceptance");
		await page.goto(projectPath(`forms/versions/${version}`));

		// Unsaved wording typed before the picker opens.
		await page.getByLabel("Question Text", { exact: true }).fill("Notes typed before the library failed");

		// A malformed project variable makes the library read fail for this one open.
		const { organizationId, projectId } = manifest();
		putVariables([
			{
				id: BROKEN,
				level: "project",
				organizationId,
				projectId,
				code: "SynthBroken1",
				group: "Synthetic Broken",
				section: "Record",
				settings: { exportColumn: "Synthetic_Broken", kind: "text", source: SOURCE }
			}
		]);
		const dialog = picker(page);
		try {
			await opener(page).click();
			await expect(dialog.getByRole("heading", { name: "Couldn't load the library." })).toBeVisible();
			await expect(dialog.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
			await expectAxeClean(page, "the picker's failed read");
		} finally {
			removeVariables([BROKEN]);
		}
		await dialog.getByRole("button", { name: "Try again", exact: true }).click();
		await dialog.getByRole("radio", { name: /^Topography1 / }).check();
		await dialog.getByRole("button", { name: "Add Topography1", exact: true }).click();
		await expect(dialog).toBeHidden();

		// The typed wording survived the failure, and the copy landed in its own section.
		const list = questionList(page);
		await expect(list).toContainText("Notes typed before the library failed");
		await expect(page.getByLabel("Question ID", { exact: true })).toHaveValue("Topography");

		// A Climate copy can join a form about play events. The play question then cannot leave first: the form
		// would ask only about a zone, which map packages use for the Inventory round. The other order is fine.
		const preview = page.getByRole("region", { name: "Collector view", exact: true });
		await expect(preview).toContainText("Standard round");
		await opener(page).click();
		await dialog.getByRole("radio", { name: new RegExp(`^${SHADE.code} `) }).check();
		await dialog.getByRole("button", { name: `Add ${SHADE.code}`, exact: true }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByLabel("Question ID", { exact: true })).toHaveValue("Synthetic_Shade");
		const choose = (label: string) =>
			list.locator("button[data-question-select]").filter({ hasText: label }).click();
		const remove = page.getByRole("button", { name: "Remove question", exact: true });
		await choose("Topography");
		await expect(page.getByLabel("Question ID", { exact: true })).toHaveValue("Topography");
		await expect(page.getByRole("main").getByText(`Cannot be removed now. ${ROUND_REASON}`)).toBeVisible();
		await expect(remove).toHaveCount(0);
		await expectAxeClean(page, "a copy that cannot be removed yet");

		await choose(SHADE.label);
		await remove.click();
		await expect(list).not.toContainText(SHADE.label);
		await choose("Topography");
		await remove.click();
		await expect(list).not.toContainText("Topography");
		await expect(list.locator(":scope > li")).toHaveCount(1);
		await expect(preview).toContainText("Standard round");
		await noSidewaysScroll(page, "the editor");
	});
});

test.describe("a project viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("sees a published version read-only, with no way to add from the library and no library read", async ({
		page
	}) => {
		// A viewer cannot open a draft at all; the published version is the editor screen they can reach.
		const before = readsNow("listProjectLibraryVariables");
		await page.goto(projectPath(`forms/versions/${SEED.form.published}`));
		await expect(
			page
				.getByRole("main")
				.getByText("A published version cannot change. Only project managers can start a new draft.")
		).toBeVisible();
		await expect(opener(page)).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Add a question", exact: true })).toHaveCount(0);
		await expectReads("listProjectLibraryVariables", before, 0);
	});
});
