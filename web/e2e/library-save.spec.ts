import { expect, type Locator, type Page, test } from "@playwright/test";

import { ADDED_SOURCE, type RawDefinition, type RawQuestion } from "../src/features/forms/raw";
import { blankDefinition } from "../src/features/forms/starter";
import { FORM_SCHEMA_VERSION } from "../src/lib/forms/definition";
import { api, listSites } from "./support/api";
import { authFile } from "./support/auth";
import {
	expectAxeClean,
	expectReads,
	putVariables,
	readsNow,
	removeVariables,
	removeVariablesByCodePrefix,
	type StoredVariable,
	storedVariable,
	type SyntheticVariable,
	variablesByCode
} from "./support/library";
import { manifest, projectPath, SEED } from "./support/manifest";
import {
	focusInside,
	isAction,
	loseNextReply,
	noSidewaysScroll,
	showTheme,
	tabTo,
	watchActions,
	words
} from "./support/page";

/**
 * Plan WEB-66 (implementation plan 6.2, `e2e/library-save.spec.ts` cases 1 to 9; behaviour in plan sections 4
 * and 5; LIBRARY-UI.md 5.3): "Save to library" in Question settings of an editable draft. A question becomes a
 * variable in the Project library, one of the project's sites, or (for organization owners and admins) the
 * Organization library, with the one unsaved parent its display rule needs in the same request. The question is
 * then tagged, the draft is unsaved until the next ordinary Save draft stores the tag, and a toast links to the
 * variable. Local stack only.
 *
 * Each test makes its own draft through the API (the forms are fixtures, not what is under test) and discards it
 * at the end. Every variable the page creates gets a code that starts with this run's prefix, and is removed by
 * that prefix afterwards, even when a test stops part-way. The few variables a test only reads (a parent a copy
 * is linked to, and a code someone else takes while the dialog is open) are written straight into the local
 * database with fixed identities of their own (`7e660000-…`), so no test depends on the screens it checks;
 * everything the feature itself creates goes through the page, and is then checked in the database and counted
 * in the API's request log (one create per save, never a second one after a refusal or a lost reply).
 */

/** This run's codes: a letter first, then letters and digits. Each test adds two letters of its own. */
const RUN = `W66s${Date.now().toString(36)}`;
const id = (n: number) => `7e660000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FIXTURE_IDS = [1, 2, 3, 4, 5, 6].map(id);

const CREATE = "createProjectLibraryVariables";
const READS = "listProjectLibraryVariables";
const FIXTURE_SOURCE = "Synthetic local acceptance row";
const CLIMB_RUN = [
	{ code: "climb", label: "Climbing" },
	{ code: "run", label: "Running" }
];
const LOW_HIGH = [
	{ code: "low", label: "Low" },
	{ code: "high", label: "High" }
];
const ALONE_WITH = [
	{ code: "alone", label: "Alone" },
	{ code: "with_others", label: "With others" }
];

/* Copy, as the components say it (SaveToLibraryDialog.tsx unless noted). */
const DIALOG_DESCRIPTION = "Other forms can then add it from the library. This form keeps the question as it is.";
const CODE_HINT = "Not editable after first save.";
const GROUP_HINT = "Pick a group or type a new one.";
const COLUMN_HINT = "The question's ID. It is shown, not asked.";
/** settings.ts `groupProblem` and `codeProblem`. */
const GROUP_PROBLEM = "Use 1 to 100 characters.";
const CODE_PATTERN = "Start with a letter, then use letters, digits, - or _ (up to 100).";
/** The local check (`takenText`) and the API's refusal (write-result.ts) say it alike. */
const taken = (code: string, level = "Project") =>
	`${code} is already a code in the ${level} library. Choose another code.`;
const alsoSave = (label: string) => `Also save ${label}, which this question's display rule needs`;
const WITHOUT_RULE = "Save this question without its display rule";
const UNTICKED = "This question will be saved without its display rule.";
const ONE_TAG = "Save the draft to keep its source tag. The variable stays in the library either way.";
const TWO_TAGS = "Save the draft to keep their source tags. The variables stay in the library either way.";
const UNCONFIRMED = "Activity Maps could not confirm the save.";
const FOUND_AFTER_LOSS =
	"A variable with this code is in the library. Check it is the one you saved before you use it.";
/** levels.ts `destinationsFor`. */
const LEVEL_DESCRIPTION = {
	project: "Only this project's forms can use it.",
	site: "Only this site's forms can use it.",
	organization: "Every project in this organization can use it."
};
/** forms/model.ts `FORMAT_LABEL.one`, as the Library panel's row names the format. */
const FORMAT_ONE = "Allow single response only";
/** DraftEditorScreen.tsx: the read-only note on a published version, for a manager and for anyone else. */
const PUBLISHED_FOR_MANAGER = "A published version cannot change. Start a new draft to edit.";
const PUBLISHED_FOR_VIEWER = "A published version cannot change. Only project managers can start a new draft.";

test.afterAll(() => {
	removeVariablesByCodePrefix(RUN);
	removeVariables(FIXTURE_IDS);
});

/* ── Drafts ───────────────────────────────────────────────────────────────── */

type Stored = { etag: string; state: string; definition: RawDefinition };
const versions = () => `/v1/projects/${manifest().projectId}/form-versions`;
const stored = (version: string) => api<Stored>("manager", "GET", `${versions()}/${version}`);
const storedQuestion = async (version: string, questionId: string) =>
	(await stored(version)).definition.questions.find(question => question.id === questionId);
const editorPath = (version: string) => projectPath(`forms/versions/${version}`);

/** A single-choice question written in the editor (no source tag), in the Play section. */
function choice(questionId: string, code: string, label: string, extra: Partial<RawQuestion> = {}): RawQuestion {
	return {
		id: questionId,
		code,
		exportColumn: questionId,
		act: "Play",
		label,
		kind: "one",
		options: CLIMB_RUN,
		columns: 2,
		source: ADDED_SOURCE,
		...extra
	};
}

/**
 * A new form of its own whose first draft holds `questions` and then the blank template's Notes. Its version
 * code is added to `made`, so the test discards it at the end.
 */
async function newDraft(name: string, questions: RawQuestion[], made: string[]): Promise<string> {
	const code = `save-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
	const blank = blankDefinition(code, name);
	await api("manager", "POST", `/v1/projects/${manifest().projectId}/forms`, {
		code,
		name,
		schema_version: FORM_SCHEMA_VERSION,
		definition: { ...blank, questions: [...questions, ...blank.questions] }
	});
	const version = `${code}-v1`;
	made.push(version);
	return version;
}

/** Discards the drafts a test made, at the revision each has now. One already gone is left alone. */
async function discardDrafts(made: readonly string[]) {
	for (const version of made) {
		try {
			const draft = await stored(version);
			if (draft.state === "draft")
				await api("manager", "DELETE", `${versions()}/${version}`, undefined, draft.etag);
		} catch {
			// Gone already, or the API is not answering: nothing more to undo here.
		}
	}
}

/* ── Fixtures a test only reads ───────────────────────────────────────────── */

function projectVariable(n: number, code: string, settings: Record<string, unknown> = {}): SyntheticVariable {
	const { organizationId, projectId } = manifest();
	return {
		id: id(n),
		level: "project",
		organizationId,
		projectId,
		code,
		group: "Synthetic Save Fixtures",
		section: "Play",
		settings: {
			label: `Synthetic fixture ${code}`,
			exportColumn: `${code}_column`,
			kind: "one",
			options: CLIMB_RUN,
			source: FIXTURE_SOURCE,
			...settings
		}
	};
}

/** A form question copied from a Project variable, tagged as the picker tags it. */
function copyOf(variable: SyntheticVariable, questionId: string, edited: boolean): RawQuestion {
	return choice(questionId, variable.code, String(variable.settings.label), {
		librarySource: {
			variableId: variable.id,
			level: "project",
			code: variable.code,
			copiedRevision: 1,
			copiedAt: "2026-12-01T12:00:00Z",
			edited
		}
	});
}

/** The one variable this organization holds with `code`, as the page saved it. */
function onlyVariable(code: string): StoredVariable {
	const rows = variablesByCode(code);
	expect(
		rows.map(row => row.code),
		`variables with code ${code}`
	).toEqual([code]);
	return rows[0]!;
}

/* ── The page ─────────────────────────────────────────────────────────────── */

/**
 * Read inside the main landmark: just after a load, Next.js can still hold a hidden, streamed copy of the page
 * outside main, and a page-wide lookup would match both.
 */
const main = (page: Page) => page.getByRole("main");
const questionIdField = (page: Page) => main(page).getByLabel("Question ID", { exact: true });
const questionList = (page: Page) => page.getByRole("list", { name: "Questions in this version" });
const saveButton = (page: Page) => page.getByRole("button", { name: "Save draft", exact: true });
const sourceOf = (page: Page) => main(page).getByRole("group", { name: "Library source" });
const unsaved = (page: Page) => main(page).getByText("Unsaved changes", { exact: true });
/** The trigger in Question settings; while the dialog is open the page behind it is hidden, and so is this. */
const saveTrigger = (page: Page) => main(page).getByRole("button", { name: "Save to library", exact: true });
const dialogFor = (page: Page, label: string) =>
	page.getByRole("dialog", { name: `Save ${label} to the library`, exact: true });
const submitOf = (dialog: Locator) => dialog.getByRole("button", { name: "Save to library", exact: true });
const levelsOf = (dialog: Locator) => dialog.getByRole("radiogroup", { name: "Level" });
const levelOf = (dialog: Locator, name: string) => levelsOf(dialog).getByRole("radio", { name, exact: true });
const groupOf = (dialog: Locator) => dialog.getByLabel("Group", { exact: true });
const codeOf = (dialog: Locator) => dialog.getByLabel("Code", { exact: true });
const toastAction = (page: Page, code: string) => page.getByRole("button", { name: `Open ${code}`, exact: true });

/**
 * The project's sites in the order the level question lists them. Read, not assumed: other specs add sites and
 * leave them, so a workspace used before has more than the seed's two.
 */
const sitesByName = async () =>
	(await listSites()).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }));
const siteLevel = (site: { name: string }) => new RegExp(`^${words(`Site · ${site.name}`)}`);

/* "Add from library", for the picker in another form (library-picker.spec.ts). */
const opener = (page: Page) => page.getByRole("button", { name: "Add from library", exact: true });
const inline = (page: Page) => (page.viewportSize()?.width ?? 0) >= 1024;
const panelOf = (page: Page) =>
	inline(page)
		? page.getByRole("region", { name: "Library", exact: true })
		: page.getByRole("dialog", { name: "Library", exact: true });
const rowOf = (panel: Locator, variableId: string) => panel.locator(`li[data-variable="${variableId}"]`);
const boxOf = (panel: Locator, variableId: string) => rowOf(panel, variableId).getByRole("checkbox");

/**
 * The source line, "From the Project library · W66…". When the code links to the variable, the link carries
 * ", open it in the library" for screen readers, so the pattern allows it.
 */
function sourceLine(level: string, code: string, ...marks: string[]): RegExp {
	return new RegExp(
		`${words(`From the ${level} library · ${code}`)}(?:,\\s+open it in the library)?${marks.map(mark => words(` · ${mark}`)).join("")}`
	);
}

const sourceLink = (page: Page, code: string) =>
	sourceOf(page).getByRole("link", { name: new RegExp(`^${words(code)}\\b`) });

/**
 * Waits until the page is interactive (library-picker.spec.ts): the collector view's Device switch answers only
 * once React has hydrated the page. Leaves the phone view chosen.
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

async function openEditor(page: Page, version: string) {
	await page.goto(editorPath(version));
	await interactive(page);
}

async function select(page: Page, question: RawQuestion) {
	await questionList(page).locator("button[data-question-select]").filter({ hasText: question.label }).click();
	await expect(questionIdField(page)).toHaveValue(question.id);
}

/** Opens Save to library for the selected question and waits until the library is read and the levels show. */
async function openSave(page: Page, label: string): Promise<Locator> {
	await saveTrigger(page).click();
	const dialog = dialogFor(page, label);
	await expect(dialog).toBeVisible();
	await expect(levelsOf(dialog)).toBeVisible();
	return dialog;
}

async function saveDraft(page: Page) {
	await saveButton(page).click();
	await expect(saveButton(page)).toHaveAccessibleDescription("All changes saved.");
}

/**
 * The bodies of the create requests the page sends from now on, as they leave the browser: only a create
 * carries `client_key`. Read only, to see which rows one request holds and in what order.
 */
function watchCreates(page: Page): string[] {
	const bodies: string[] = [];
	page.on("request", request => {
		if (!isAction(request)) return;
		const body = request.postData() ?? "";
		if (body.includes('"client_key"')) bodies.push(body);
	});
	return bodies;
}

const clientKeys = (body: string) => [...body.matchAll(/"client_key":"([a-z0-9_]+)"/g)].map(match => match[1]);

/* ── Tests ────────────────────────────────────────────────────────────────── */

test.describe("a project manager", () => {
	test.use({ storageState: authFile("manager") });

	test("saves an untagged question to the Project library in one request; the question is tagged, the draft is unsaved until Save draft stores the tag, and another form's picker offers the variable", async ({
		page
	}) => {
		test.setTimeout(240_000);
		const prefix = `${RUN}ta`;
		const question = choice(`${prefix}_shade`, `${prefix}Shade`, "Synthetic shade over the play space");
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library acceptance", [question], made);
			const actions = watchActions(page);
			const lists = readsNow(READS);
			const creates = readsNow(CREATE);
			await openEditor(page, version);
			await expect(questionIdField(page)).toHaveValue(question.id);
			await expect(sourceOf(page)).toHaveCount(0);
			await expect(saveButton(page)).toHaveAccessibleDescription("No changes since the last save.");
			// A question that is not a copy reads nothing until the dialog asks for the library.
			await actions.settled();
			expect(actions.sent(), "Server Actions before the dialog opens").toBe(0);
			await expectReads(READS, lists, 0);

			const dialog = await openSave(page, question.label);
			await expect(dialog).toHaveAccessibleDescription(DIALOG_DESCRIPTION);
			await expectReads(READS, lists, 1);
			// Level: Project first and chosen, then each of the project's sites by name. A project manager who is
			// not an owner or admin is not offered the Organization library.
			await expect(levelsOf(dialog).getByRole("radio")).toHaveText([
				/^Project/,
				...(await sitesByName()).map(siteLevel)
			]);
			await expect(levelOf(dialog, "Project")).toBeChecked();
			await expect(levelOf(dialog, "Project")).toHaveAccessibleDescription(LEVEL_DESCRIPTION.project);
			for (const site of [SEED.siteNames.empty, SEED.siteNames.fallCreek]) {
				await expect(levelOf(dialog, `Site · ${site}`)).not.toBeChecked();
				await expect(levelOf(dialog, `Site · ${site}`)).toHaveAccessibleDescription(LEVEL_DESCRIPTION.site);
			}
			await expect(levelOf(dialog, "Organization")).toHaveCount(0);
			// Group: typed, with the library's own groups offered as it is typed.
			const group = groupOf(dialog);
			await expect(group).toHaveValue("");
			await expect(group).toHaveAccessibleDescription(GROUP_HINT);
			const groups = dialog.locator("datalist");
			await expect(group).toHaveAttribute("list", (await groups.getAttribute("id")) ?? "a datalist id");
			await expect(groups.locator('option[value="Target Child Details"]')).toHaveCount(1);
			// Code: prefilled from the question. Data column: the question's ID, shown and not asked.
			const code = codeOf(dialog);
			await expect(code).toHaveValue(question.code);
			await expect(code).toHaveAccessibleDescription(CODE_HINT);
			const column = dialog.getByLabel("Data column", { exact: true });
			await expect(column).toHaveValue(question.id);
			await expect(column).toHaveAttribute("readonly", "");
			await expect(column).toHaveAccessibleDescription(COLUMN_HINT);
			await noSidewaysScroll(page, "the Save to library dialog");
			await expectAxeClean(page, "the Save to library dialog");

			// A group is needed: Save says so on the field, moves focus there, and sends nothing.
			let sent = actions.sent();
			await submitOf(dialog).click();
			await expect(group).toBeFocused();
			await expect(group).toHaveAccessibleDescription(GROUP_PROBLEM);
			await expect(group).toHaveAttribute("aria-invalid", "true");
			await actions.settled();
			expect(actions.sent() - sent, "Server Actions for a Save without a group").toBe(0);
			await expectReads(CREATE, creates, 0);

			await group.fill("Site specifics");
			sent = actions.sent();
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);
			// The toast says where the variable is, that the draft still has to be saved, and links to it.
			await expect(page.getByText(`${question.code} is in the Project library`).first()).toBeVisible();
			await expect(page.getByText(ONE_TAG).first()).toBeVisible();
			await expect(toastAction(page, question.code)).toBeVisible();
			// The question is linked now, which takes the trigger away: focus lands on its source line.
			await expect(sourceOf(page)).toBeFocused();
			await expect(saveTrigger(page)).toHaveCount(0);
			await expectReads(CREATE, creates, 1);
			await actions.settled();
			expect(actions.sent() - sent, "the create and one library read after it").toBe(2);
			await expectReads(READS, lists, 2);

			// One variable, on the Project level, whose data column is the question's ID. The form's own keys
			// (id, code, act, the source tag) are not settings.
			const variable = onlyVariable(question.code);
			expect(variable).toMatchObject({
				level: "project",
				siteId: null,
				group: "Site specifics",
				section: "Play",
				revision: 1
			});
			expect(variable.settings).toMatchObject({
				label: question.label,
				exportColumn: question.id,
				kind: "one",
				options: CLIMB_RUN,
				source: ADDED_SOURCE
			});
			for (const key of ["id", "code", "act", "librarySource", "dependsOn"])
				expect(Object.keys(variable.settings), `the variable's settings have no ${key}`).not.toContain(key);

			// The source line names the new variable and links to its page, through the library read again.
			await expect(sourceOf(page)).toContainText(sourceLine("Project", question.code));
			await expect(sourceLink(page, question.code)).toHaveAttribute(
				"href",
				projectPath(`library/variables/${variable.id}`)
			);
			await expect(sourceOf(page)).toContainText(
				"No saved form in this project uses it yet. Saved forms only; edits here count once saved."
			);
			// Only the tag changed, and only on this page: the draft is unsaved and Save draft is offered.
			await expect(unsaved(page)).toBeVisible();
			await expect(saveButton(page)).toBeEnabled();
			expect((await storedQuestion(version, question.id))?.librarySource).toBeUndefined();
			await noSidewaysScroll(page, "the editor after Save to library");
			await expectAxeClean(page, "a question just saved to the library");

			// The next ordinary Save draft stores the tag; the rest of the question is as it was.
			await saveDraft(page);
			const saved = await storedQuestion(version, question.id);
			expect(saved).toMatchObject({
				...question,
				librarySource: {
					variableId: variable.id,
					level: "project",
					code: question.code,
					copiedRevision: 1,
					edited: false
				}
			});
			expect(Number.isNaN(Date.parse(saved?.librarySource?.copiedAt ?? ""))).toBe(false);
			// The save reads the library again, and this saved form now uses the variable.
			await expectReads(READS, lists, 3);
			await expect(sourceOf(page)).toContainText("Used in 1 saved form in this project.");

			// The code opens the variable's own page.
			await sourceLink(page, question.code).click();
			await expect(page).toHaveURL(url => url.pathname === projectPath(`library/variables/${variable.id}`));
			await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(question.code);
			await expect(main(page).getByLabel("Data column", { exact: true })).toHaveValue(question.id);

			// Another form of the project can add it from the library.
			const other = await newDraft("Save to library picker acceptance", [], made);
			await openEditor(page, other);
			await opener(page).click();
			const panel = panelOf(page);
			await panel.getByRole("searchbox", { name: "Search variables" }).fill(question.code);
			await expect(boxOf(panel, variable.id)).toBeVisible();
			await expect(boxOf(panel, variable.id)).not.toBeChecked();
			await expect(rowOf(panel, variable.id)).toContainText(question.label);
			await expect(rowOf(panel, variable.id)).toContainText(`${FORMAT_ONE} · Project`);
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});

	test("the toast's Open link asks about the unsaved draft first, then opens the variable, which stays in the library without a draft save", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}tb`;
		const question = choice(`${prefix}_cover`, `${prefix}Cover`, "Synthetic ground cover");
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library toast acceptance", [question], made);
			await openEditor(page, version);
			const dialog = await openSave(page, question.label);
			await groupOf(dialog).fill("Synthetic ground");
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);

			// The draft has the unsaved tag, so the toast's link goes through the editor's leave guard.
			await toastAction(page, question.code).click();
			const leaving = page.getByRole("dialog", { name: "Save your changes first?" });
			await expect(leaving).toBeVisible();
			await expect(page).toHaveURL(url => url.pathname === editorPath(version));
			const variable = onlyVariable(question.code);
			await leaving.getByRole("button", { name: "Leave without saving", exact: true }).click();
			await expect(page).toHaveURL(url => url.pathname === projectPath(`library/variables/${variable.id}`));
			await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(question.code);
			await expect(main(page).getByLabel("Data column", { exact: true })).toHaveValue(question.id);

			// Leaving without saving kept the draft as it was; the variable is in the library all the same.
			expect((await storedQuestion(version, question.id))?.librarySource).toBeUndefined();
			expect(storedVariable(variable.id)).toMatchObject({ code: question.code, level: "project", revision: 1 });
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});

	test("a code the library already has is refused on the field before anything is sent, and a code taken meanwhile is refused by the library with every input kept", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}tc`;
		const held = projectVariable(1, `${prefix}Taken`);
		const race = projectVariable(2, `${prefix}Race`);
		// The question's own code is one the Project library already holds.
		const question = choice(`${prefix}_surface`, held.code, "Synthetic surface under the swings");
		const made: string[] = [];
		putVariables([held]);
		try {
			const version = await newDraft("Save to library taken code acceptance", [question], made);
			const actions = watchActions(page);
			await openEditor(page, version);
			const dialog = await openSave(page, question.label);
			const code = codeOf(dialog);
			const group = groupOf(dialog);
			await expect(code).toHaveValue(held.code);
			await expect(code).toHaveAccessibleDescription(taken(held.code));
			await expect(code).toHaveAttribute("aria-invalid", "true");
			await expectAxeClean(page, "a code the library already has");

			await group.fill("Synthetic surfaces");
			const creates = readsNow(CREATE);
			let sent = actions.sent();
			await submitOf(dialog).click();
			await expect(code).toBeFocused();
			await actions.settled();
			expect(actions.sent() - sent, "Server Actions for a Save with a taken code").toBe(0);
			await expectReads(CREATE, creates, 0);

			// Codes are unique within one library: a site's library does not hold it.
			await levelOf(dialog, `Site · ${SEED.siteNames.fallCreek}`).click();
			await expect(code).toHaveAccessibleDescription(CODE_HINT);
			await expect(code).not.toHaveAttribute("aria-invalid", "true");
			await levelOf(dialog, "Project").click();
			await expect(code).toHaveAccessibleDescription(taken(held.code));
			// A code the library could never accept says how codes are written.
			await code.fill("9surface");
			await expect(code).toHaveAccessibleDescription(CODE_PATTERN);

			// A free code, which another manager saves first while this dialog is open: the library refuses it.
			await code.fill(race.code);
			await expect(code).toHaveAccessibleDescription(CODE_HINT);
			putVariables([race]);
			sent = actions.sent();
			await submitOf(dialog).click();
			await expect(code).toHaveAccessibleDescription(taken(race.code));
			await expect(code).toBeFocused();
			// Said once, beside the code, not again in a note above the form.
			await expect(dialog.getByText(taken(race.code), { exact: true })).toHaveCount(1);
			// Nothing was saved, and every input is as it was typed.
			await expectReads(CREATE, creates, 0, 1);
			await actions.settled();
			expect(actions.sent() - sent, "Server Actions for the refused save").toBe(1);
			expect(variablesByCode(race.code).map(row => row.id)).toEqual([race.id]);
			expect(variablesByCode(held.code).map(row => row.id)).toEqual([held.id]);
			await expect(code).toHaveValue(race.code);
			await expect(group).toHaveValue("Synthetic surfaces");
			await expect(levelOf(dialog, "Project")).toBeChecked();
			await expectAxeClean(page, "a code the library refused");

			// Cancel returns to the trigger; the question is not linked.
			await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(saveTrigger(page)).toBeFocused();
			await expect(sourceOf(page)).toHaveCount(0);
			await expect(saveButton(page)).toHaveAccessibleDescription("No changes since the last save.");
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
			removeVariables([held.id, race.id]);
		}
	});

	test("a question whose display rule needs an unsaved question offers it ticked, and saves both in one request, parent first, or neither when the parent's code is taken", async ({
		page
	}) => {
		test.setTimeout(240_000);
		const prefix = `${RUN}td`;
		const parent = choice(`${prefix}_type`, `${prefix}Type`, "Synthetic play type");
		const child = choice(`${prefix}_height`, `${prefix}Height`, "Synthetic climbing height", {
			options: LOW_HIGH,
			dependsOn: { kind: "equals", question: parent.id, option: "climb" },
			openedBy: "Shown because the play is climbing"
		});
		const rival = projectVariable(3, parent.code);
		const parentCode = `${prefix}Type2`;
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library parent acceptance", [parent, child], made);
			await openEditor(page, version);
			await select(page, child);
			const dialog = await openSave(page, child.label);
			const keep = dialog.getByRole("checkbox", { name: alsoSave(parent.label), exact: true });
			const parentField = dialog.getByLabel(`Code for ${parent.label}`, { exact: true });
			await expect(keep).toBeChecked();
			await expect(parentField).toHaveValue(parent.code);
			await expect(parentField).toHaveAccessibleDescription(CODE_HINT);
			await expect(codeOf(dialog)).toHaveValue(child.code);
			await expectAxeClean(page, "a question offered with the parent its rule needs");
			await groupOf(dialog).fill("Synthetic play details");

			// Another manager takes the parent's code while the dialog is open: the library refuses the pair, so
			// neither variable is saved.
			putVariables([rival]);
			const bodies = watchCreates(page);
			const creates = readsNow(CREATE);
			await submitOf(dialog).click();
			await expect(parentField).toHaveAccessibleDescription(taken(parent.code));
			await expect(parentField).toBeFocused();
			await expect(dialog.getByText(taken(parent.code), { exact: true })).toHaveCount(1);
			await expect(codeOf(dialog)).toHaveAccessibleDescription(CODE_HINT);
			await expectReads(CREATE, creates, 0, 1);
			expect(variablesByCode(child.code), "the question was not saved without its parent").toEqual([]);
			expect(variablesByCode(parent.code).map(row => row.id)).toEqual([rival.id]);
			await expect(codeOf(dialog)).toHaveValue(child.code);
			await expect(groupOf(dialog)).toHaveValue("Synthetic play details");
			await expect(keep).toBeChecked();

			// Another code for the parent: both are saved together, in one request that sends the parent first.
			await parentField.fill(parentCode);
			await expect(parentField).toHaveAccessibleDescription(CODE_HINT);
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);
			await expect(
				page.getByText(`${child.code} and ${parentCode} are in the Project library`).first()
			).toBeVisible();
			await expect(page.getByText(TWO_TAGS).first()).toBeVisible();
			await expect(sourceOf(page)).toBeFocused();
			await expectReads(CREATE, creates, 1, 1);
			expect(bodies, "one request for the refused pair, one for the saved pair").toHaveLength(2);
			for (const body of bodies)
				expect(clientKeys(body), "the parent goes first").toEqual(["parent", "question"]);
			expect(bodies[1], "the question's rule names the parent saved with it").toContain(
				'"question":"new:parent"'
			);

			// The library's question names the library's parent by its identity; both keep their own data column.
			const savedParent = onlyVariable(parentCode);
			const savedChild = onlyVariable(child.code);
			expect(savedParent).toMatchObject({ level: "project", group: "Synthetic play details", section: "Play" });
			expect(savedChild).toMatchObject({ level: "project", group: "Synthetic play details", section: "Play" });
			expect(savedParent.settings).toMatchObject({ label: parent.label, exportColumn: parent.id });
			expect(savedChild.settings).toMatchObject({
				label: child.label,
				exportColumn: child.id,
				dependsOn: { kind: "equals", question: savedParent.id, option: "climb" },
				openedBy: "Shown because the play is climbing"
			});

			// Both questions are tagged; the form's rule still names the parent by its question ID.
			await expect(sourceOf(page)).toContainText(sourceLine("Project", child.code));
			await select(page, parent);
			await expect(sourceOf(page)).toContainText(sourceLine("Project", parentCode));
			await expect(sourceLink(page, parentCode)).toHaveAttribute(
				"href",
				projectPath(`library/variables/${savedParent.id}`)
			);
			await expect(saveTrigger(page)).toHaveCount(0);
			await expect(unsaved(page)).toBeVisible();
			await saveDraft(page);
			expect(await storedQuestion(version, parent.id)).toMatchObject({
				code: parent.code,
				librarySource: { variableId: savedParent.id, level: "project", code: parentCode, edited: false }
			});
			expect(await storedQuestion(version, child.id)).toMatchObject({
				dependsOn: { kind: "equals", question: parent.id, option: "climb" },
				librarySource: { variableId: savedChild.id, level: "project", code: child.code, edited: false }
			});
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
			removeVariables([rival.id]);
		}
	});

	test("unticking the parent saves the question alone without its display rule, and the form keeps the rule", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}te`;
		const parent = choice(`${prefix}_kind`, `${prefix}Kind`, "Synthetic equipment kind");
		const child = choice(`${prefix}_use`, `${prefix}Use`, "Synthetic equipment use", {
			options: LOW_HIGH,
			dependsOn: { kind: "equals", question: parent.id, option: "run" }
		});
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library untick acceptance", [parent, child], made);
			await openEditor(page, version);
			await select(page, child);
			const dialog = await openSave(page, child.label);
			const keep = dialog.getByRole("checkbox", { name: alsoSave(parent.label), exact: true });
			await keep.uncheck();
			await expect(dialog.getByText(UNTICKED, { exact: true })).toBeVisible();
			await expect(dialog.getByLabel(`Code for ${parent.label}`, { exact: true })).toHaveCount(0);
			await groupOf(dialog).fill("Synthetic equipment");
			const bodies = watchCreates(page);
			const creates = readsNow(CREATE);
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByText(`${child.code} is in the Project library`).first()).toBeVisible();
			await expect(page.getByText(ONE_TAG).first()).toBeVisible();
			await expectReads(CREATE, creates, 1);
			expect(bodies.map(clientKeys), "one request, for the question alone").toEqual([["question"]]);

			const variable = onlyVariable(child.code);
			expect(variable.settings).toMatchObject({ exportColumn: child.id, options: LOW_HIGH });
			expect(Object.keys(variable.settings), "saved without its display rule").not.toContain("dependsOn");
			expect(variablesByCode(parent.code), "the parent stays out of the library").toEqual([]);

			// The question is tagged and keeps its rule in the form; the parent is not tagged and can still be saved.
			await expect(sourceOf(page)).toContainText(sourceLine("Project", child.code));
			await select(page, parent);
			await expect(sourceOf(page)).toHaveCount(0);
			await expect(saveTrigger(page)).toBeVisible();
			await saveDraft(page);
			expect(await storedQuestion(version, child.id)).toMatchObject({
				dependsOn: { kind: "equals", question: parent.id, option: "run" },
				librarySource: { variableId: variable.id, edited: false }
			});
			expect((await storedQuestion(version, parent.id))?.librarySource).toBeUndefined();
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});

	test("a display rule that needs two unsaved questions is told to save one first, and can be saved without the rule", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}tf`;
		const kind = choice(`${prefix}_type`, `${prefix}Type`, "Synthetic activity type");
		const company = choice(`${prefix}_company`, `${prefix}Company`, "Synthetic company kept", {
			options: ALONE_WITH
		});
		const mood = choice(`${prefix}_mood`, `${prefix}Mood`, "Synthetic mood while playing", {
			options: LOW_HIGH,
			dependsOn: {
				kind: "all",
				of: [
					{ kind: "equals", question: kind.id, option: "climb" },
					{ kind: "equals", question: company.id, option: "alone" }
				]
			}
		});
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library two parents acceptance", [kind, company, mood], made);
			const actions = watchActions(page);
			await openEditor(page, version);
			await select(page, mood);
			const dialog = await openSave(page, mood.label);
			await expect(dialog.getByText(`Save ${kind.label} to the library first`, { exact: true })).toBeVisible();
			await expect(dialog.getByRole("checkbox", { name: /^Also save/ })).toHaveCount(0);
			const drop = dialog.getByRole("checkbox", { name: WITHOUT_RULE, exact: true });
			await expect(drop).not.toBeChecked();
			await groupOf(dialog).fill("Synthetic moods");

			// Save without the box ticked says what to do, beside the box, and sends nothing.
			const creates = readsNow(CREATE);
			const sent = actions.sent();
			await submitOf(dialog).click();
			await expect(drop).toBeFocused();
			const why = `Save ${kind.label} first, or tick this to save the question without its display rule.`;
			await expect(dialog.getByText(why, { exact: true })).toBeVisible();
			await actions.settled();
			expect(actions.sent() - sent, "Server Actions before the box is ticked").toBe(0);
			await expectReads(CREATE, creates, 0);
			await expectAxeClean(page, "a rule that needs two unsaved questions");

			await drop.check();
			await expect(dialog.getByText(why, { exact: true })).toHaveCount(0);
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByText(`${mood.code} is in the Project library`).first()).toBeVisible();
			await expectReads(CREATE, creates, 1);
			const variable = onlyVariable(mood.code);
			expect(Object.keys(variable.settings), "saved without its display rule").not.toContain("dependsOn");
			expect(variablesByCode(kind.code)).toEqual([]);
			expect(variablesByCode(company.code)).toEqual([]);

			// The form keeps the rule; only the library's variable is without it.
			await saveDraft(page);
			expect(await storedQuestion(version, mood.id)).toMatchObject({
				dependsOn: mood.dependsOn,
				librarySource: { variableId: variable.id, edited: false }
			});
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});

	test("a question and a variable its rule needs that would share a data column are refused before sending, with the way past", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}tg`;
		const column = `${prefix}_col`;
		const linked = projectVariable(5, `${prefix}Linked`, {
			label: "Synthetic linked play kind",
			exportColumn: column
		});
		// A copy of the variable whose ID was changed in this form, so the variable's own data column is free in
		// the form and another question took it as its ID.
		const copy = copyOf(linked, `${prefix}_renamed`, true);
		const clash = choice(column, `${prefix}Clash`, "Synthetic clashing height", {
			options: LOW_HIGH,
			dependsOn: { kind: "equals", question: copy.id, option: "climb" }
		});
		const made: string[] = [];
		putVariables([linked]);
		try {
			const version = await newDraft("Save to library data column acceptance", [copy, clash], made);
			const actions = watchActions(page);
			await openEditor(page, version);
			await select(page, clash);
			const dialog = await openSave(page, clash.label);
			await expect(
				dialog.getByText(
					`This question and ${linked.code} would share the data column ${column}. A variable and the variables it needs must each have their own data column.`,
					{ exact: true }
				)
			).toBeVisible();
			const drop = dialog.getByRole("checkbox", { name: WITHOUT_RULE, exact: true });
			await expect(drop).not.toBeChecked();
			await groupOf(dialog).fill("Synthetic clashes");

			const creates = readsNow(CREATE);
			const sent = actions.sent();
			await submitOf(dialog).click();
			await expect(drop).toBeFocused();
			await expect(
				dialog.getByText(
					"Give each its own data column first, or tick this to save the question without its display rule.",
					{ exact: true }
				)
			).toBeVisible();
			await actions.settled();
			expect(actions.sent() - sent, "Server Actions while the data column is shared").toBe(0);
			await expectReads(CREATE, creates, 0);
			await expectAxeClean(page, "two variables on one data column");

			// Without its rule the question needs no other variable, so it can go.
			await drop.check();
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);
			await expectReads(CREATE, creates, 1);
			const variable = onlyVariable(clash.code);
			expect(variable.settings).toMatchObject({ exportColumn: column });
			expect(Object.keys(variable.settings), "saved without its display rule").not.toContain("dependsOn");
			await expect(sourceOf(page)).toContainText(sourceLine("Project", clash.code));
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
			removeVariables([linked.id]);
		}
	});

	test("offers Save to library only in an editable draft: not on a published version, not for an unedited library copy, and again once the copy is edited", async ({
		page
	}) => {
		test.setTimeout(180_000);
		await page.goto(projectPath(`forms/versions/${SEED.form.published}`));
		await expect(main(page).getByText(PUBLISHED_FOR_MANAGER)).toBeVisible();
		await expect(saveTrigger(page)).toHaveCount(0);

		const prefix = `${RUN}th`;
		const linked = projectVariable(6, `${prefix}Linked`, { label: "Synthetic linked surface" });
		const copy = copyOf(linked, `${prefix}_copy`, false);
		const made: string[] = [];
		putVariables([linked]);
		try {
			const version = await newDraft("Save to library copy acceptance", [copy], made);
			await openEditor(page, version);
			await expect(questionIdField(page)).toHaveValue(copy.id);
			await expect(sourceOf(page)).toContainText(sourceLine("Project", linked.code));
			await expect(sourceLink(page, linked.code)).toHaveAttribute(
				"href",
				projectPath(`library/variables/${linked.id}`)
			);
			// The copy is the library's variable as it is: there is nothing new to save.
			await expect(saveTrigger(page)).toHaveCount(0);

			const reworded = `${copy.label}, reworded`;
			await main(page).getByLabel("Question Text", { exact: true }).fill(reworded);
			await expect(sourceOf(page)).toContainText(sourceLine("Project", linked.code, "edited in this form"));
			await expect(saveTrigger(page)).toBeVisible();
			await expectAxeClean(page, "an edited copy that can be saved to the library");
			const dialog = await openSave(page, reworded);
			// Its code is still the variable's, which the Project library holds.
			await expect(codeOf(dialog)).toHaveValue(linked.code);
			await expect(codeOf(dialog)).toHaveAccessibleDescription(taken(linked.code));
			await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(saveTrigger(page)).toBeFocused();
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
			removeVariables([linked.id]);
		}
	});

	test("works from the keyboard alone: focus stays in the dialog, Escape and Cancel return it to the trigger, arrows choose a site, Enter saves, and focus lands on the source line", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}ti`;
		const question = choice(`${prefix}_slope`, `${prefix}Slope`, "Synthetic slope of the ground");
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library keyboard acceptance", [question], made);
			await openEditor(page, version);
			const trigger = saveTrigger(page);
			const dialog = dialogFor(page, question.label);

			await trigger.focus();
			await page.keyboard.press("Enter");
			await expect(levelsOf(dialog)).toBeVisible();
			await expect.poll(() => focusInside(dialog), { message: "focus moved into the dialog" }).toBe(true);
			for (let step = 1; step <= 12; step += 1) {
				await page.keyboard.press("Tab");
				expect(await focusInside(dialog), `focus stays in the dialog after Tab ${step}`).toBe(true);
			}
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			await expect(trigger).toBeFocused();

			await page.keyboard.press("Enter");
			await expect(levelsOf(dialog)).toBeVisible();
			await tabTo(page, dialog.getByRole("button", { name: "Cancel", exact: true }));
			await page.keyboard.press("Enter");
			await expect(dialog).toHaveCount(0);
			await expect(trigger).toBeFocused();

			await page.keyboard.press("Enter");
			const project = levelOf(dialog, "Project");
			await expect(project).toBeChecked();
			await tabTo(page, project);
			// Held as a finger holds it: the row is chosen only if the key is still down once focus has moved.
			await page.keyboard.press("ArrowDown", { delay: 100 });
			// The next level down: the first of the project's sites by name.
			const first = (await sitesByName())[0]!;
			const site = levelOf(dialog, `Site · ${first.name}`);
			await expect(site).toBeChecked();
			await expect(site).toBeFocused();
			await tabTo(page, groupOf(dialog));
			await page.keyboard.type("Keyboard specifics");
			await tabTo(page, codeOf(dialog));
			const creates = readsNow(CREATE);
			await page.keyboard.press("Enter");
			await expect(dialog).toHaveCount(0);
			await expect(sourceOf(page)).toBeFocused();
			// The site's library, named as the dialog and the source line name it.
			const where = `${first.name} site`;
			await expect(page.getByText(`${question.code} is in the ${where} library`).first()).toBeVisible();
			await expectReads(CREATE, creates, 1);
			expect(onlyVariable(question.code)).toMatchObject({
				level: "site",
				siteId: first.site_id,
				group: "Keyboard specifics"
			});
			await expect(sourceOf(page)).toContainText(sourceLine(where, question.code));
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});

	test("a lost reply is never sent again or linked on its own: the library is read again and the question is linked only when asked", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}tj`;
		const question = choice(`${prefix}_noise`, `${prefix}Noise`, "Synthetic noise at the play space");
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library lost reply acceptance", [question], made);
			const actions = watchActions(page);
			await openEditor(page, version);
			const dialog = await openSave(page, question.label);
			await groupOf(dialog).fill("Synthetic sound");
			await actions.settled();
			const bodies = watchCreates(page);
			const creates = readsNow(CREATE);

			// The API saves the variable; the reply never reaches the page.
			await loseNextReply(page);
			await submitOf(dialog).click();
			await expect(dialog).toContainText(UNCONFIRMED);
			await expect(dialog).toContainText(FOUND_AFTER_LOSS);
			await expect(dialog).not.toContainText("Nothing was saved");
			// What the library read again lists with this code, to check before linking anything.
			await expect(dialog.locator("dl")).toHaveText(
				new RegExp(
					[
						"Code",
						question.code,
						"Name",
						question.label,
						"Data column",
						question.id,
						"Level",
						"Project",
						"Revision",
						"1"
					]
						.map(words)
						.join("\\s*")
				)
			);
			const link = dialog.getByRole("button", { name: `Link the question to ${question.code}`, exact: true });
			await expect(link).toBeVisible();
			await expect(dialog.getByRole("button", { name: "Check again", exact: true })).toBeVisible();
			await expectReads(CREATE, creates, 1);
			const variable = onlyVariable(question.code);
			// Not linked yet: the question behind the dialog has no source line, even one hidden by the dialog.
			await expect(
				page.locator("main").getByRole("group", { name: "Library source", includeHidden: true })
			).toHaveCount(0);
			await expectAxeClean(page, "a variable found after a lost reply");
			await page.unroute("**/*");

			// Linked on the person's word, to the variable the read listed, without sending the create again.
			await link.click();
			await expect(dialog).toHaveCount(0);
			await expect(sourceOf(page)).toBeFocused();
			await expect(page.getByText(`${question.code} is in the Project library`).first()).toBeVisible();
			await expect(sourceOf(page)).toContainText(sourceLine("Project", question.code));
			await expect(sourceLink(page, question.code)).toHaveAttribute(
				"href",
				projectPath(`library/variables/${variable.id}`)
			);
			await expect(unsaved(page)).toBeVisible();
			await actions.settled();
			expect(bodies, "one create left the browser").toHaveLength(1);
			await expectReads(CREATE, creates, 1);
			expect(variablesByCode(question.code)).toHaveLength(1);

			await saveDraft(page);
			expect((await storedQuestion(version, question.id))?.librarySource).toMatchObject({
				variableId: variable.id,
				level: "project",
				code: question.code,
				copiedRevision: 1,
				edited: false
			});
		} finally {
			await page.unroute("**/*");
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});

	test("a lost reply is still there to check after another question was chosen, and links the question it was about", async ({
		page
	}) => {
		test.setTimeout(120_000);
		const prefix = `${RUN}tn`;
		const question = choice(`${prefix}_wind`, `${prefix}Wind`, "Synthetic wind at the play space");
		const other = choice(`${prefix}_rain`, `${prefix}Rain`, "Synthetic rain at the play space");
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library returned to acceptance", [question, other], made);
			await openEditor(page, version);
			await select(page, question);
			const dialog = await openSave(page, question.label);
			await groupOf(dialog).fill("Synthetic weather");
			const creates = readsNow(CREATE);
			await loseNextReply(page);
			await submitOf(dialog).click();
			await expect(dialog).toContainText(FOUND_AFTER_LOSS);
			await page.unroute("**/*");
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);

			// Another question's settings replace this one's, and its dialog knows nothing of the lost save.
			await select(page, other);
			const others = await openSave(page, other.label);
			await expect(groupOf(others)).toHaveValue("");
			await expect(others).not.toContainText(UNCONFIRMED);
			await page.keyboard.press("Escape");
			await expect(others).toHaveCount(0);

			await select(page, question);
			await openSave(page, question.label);
			await expect(dialog).toContainText(UNCONFIRMED);
			await expect(groupOf(dialog)).toHaveValue("Synthetic weather");
			await dialog.getByRole("button", { name: `Link the question to ${question.code}`, exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(sourceOf(page)).toContainText(sourceLine("Project", question.code));
			await saveDraft(page);
			const variable = onlyVariable(question.code);
			expect((await storedQuestion(version, question.id))?.librarySource).toMatchObject({
				variableId: variable.id,
				edited: false
			});
			expect((await storedQuestion(version, other.id))?.librarySource).toBeUndefined();
			await expectReads(CREATE, creates, 1);
		} finally {
			await page.unroute("**/*");
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});

	test("the dialog is at most 560 px wide, never scrolls sideways, and is axe-clean in Day and Dusk at each width", async ({
		page,
		isMobile
	}) => {
		test.setTimeout(240_000);
		// No entrance animation, so axe reads settled colours.
		await page.emulateMedia({ reducedMotion: "reduce" });
		const prefix = `${RUN}tk`;
		const question = choice(`${prefix}_light`, `${prefix}Light`, "Synthetic light over the play space");
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library layout acceptance", [question], made);
			const own = page.viewportSize()!;
			const sizes = isMobile ? [own] : [own, { width: 1024, height: 768 }, { width: 768, height: 1024 }];
			await page.goto(editorPath(version));
			// Each test has its own browser context, so the stored theme ends with this test.
			for (const size of sizes) {
				await page.setViewportSize(size);
				for (const theme of ["day", "dusk"] as const) {
					const where = `${size.width} px in ${theme === "day" ? "Day" : "Dusk"}`;
					await showTheme(page, theme);
					await interactive(page);
					const dialog = await openSave(page, question.label);
					const frame = (await dialog.boundingBox())!;
					expect(frame.width, `the dialog's width at ${where}`).toBeLessThanOrEqual(560);
					expect(frame.x, `the dialog's left edge at ${where}`).toBeGreaterThanOrEqual(0);
					expect(frame.x + frame.width, `the dialog's right edge at ${where}`).toBeLessThanOrEqual(
						size.width
					);
					await noSidewaysScroll(page, `the Save to library dialog at ${where}`);
					await expectAxeClean(page, `the Save to library dialog at ${where}`);
					await page.keyboard.press("Escape");
					await expect(dialog).toHaveCount(0);
					await expect(saveTrigger(page)).toBeFocused();
				}
			}
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});
});

test.describe("an organization owner", () => {
	test.use({ storageState: authFile("owner") });

	test("is offered the Organization library; a display rule on a Project variable refuses it and offers Project, which saves", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}tl`;
		const linked = projectVariable(4, `${prefix}Linked`, { label: "Synthetic linked play type" });
		const copy = copyOf(linked, `${prefix}_copy`, false);
		const child = choice(`${prefix}_reach`, `${prefix}Reach`, "Synthetic reach height", {
			options: LOW_HIGH,
			dependsOn: { kind: "equals", question: copy.id, option: "climb" }
		});
		const made: string[] = [];
		putVariables([linked]);
		try {
			const version = await newDraft("Save to library level acceptance", [copy, child], made);
			const actions = watchActions(page);
			await openEditor(page, version);
			await select(page, child);
			const dialog = await openSave(page, child.label);
			await expect(levelsOf(dialog).getByRole("radio")).toHaveText([
				/^Project/,
				...(await sitesByName()).map(siteLevel),
				/^Organization/
			]);
			await expect(levelOf(dialog, "Organization")).toHaveAccessibleDescription(LEVEL_DESCRIPTION.organization);
			const lower = `${copy.label} is in the Project library, so this question can only be saved to that level or a lower one.`;
			await expect(dialog.getByText(lower, { exact: true })).toHaveCount(0);

			await levelOf(dialog, "Organization").click();
			await expect(dialog.getByText(lower, { exact: true })).toBeVisible();
			const offer = dialog.getByRole("button", { name: "Use Project", exact: true });
			await expect(offer).toBeVisible();
			await expectAxeClean(page, "a display rule on a lower level");
			await groupOf(dialog).fill("Synthetic reach");

			// Save takes the person to the offer and sends nothing.
			const creates = readsNow(CREATE);
			const sent = actions.sent();
			await submitOf(dialog).click();
			await expect(offer).toBeFocused();
			await actions.settled();
			expect(actions.sent() - sent, "Server Actions while the level is too high").toBe(0);
			await expectReads(CREATE, creates, 0);

			await offer.click();
			await expect(levelOf(dialog, "Project")).toBeChecked();
			await expect(levelOf(dialog, "Project")).toBeFocused();
			await expect(dialog.getByText(lower, { exact: true })).toHaveCount(0);
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByText(`${child.code} is in the Project library`).first()).toBeVisible();
			await expectReads(CREATE, creates, 1);
			// The variable's rule names the library's parent by its identity; the parent is not saved again.
			const variable = onlyVariable(child.code);
			expect(variable).toMatchObject({ level: "project", siteId: null });
			expect(variable.settings.dependsOn).toEqual({ kind: "equals", question: linked.id, option: "climb" });
			expect(variablesByCode(linked.code).map(row => row.id)).toEqual([linked.id]);
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
			removeVariables([linked.id]);
		}
	});
});

test.describe("an organization admin", () => {
	test.use({ storageState: authFile("admin") });

	test("saves a question from a project's draft to the Organization library", async ({ page }) => {
		test.setTimeout(180_000);
		const prefix = `${RUN}tm`;
		const question = choice(`${prefix}_wind`, `${prefix}Wind`, "Synthetic wind across the play space");
		const made: string[] = [];
		try {
			const version = await newDraft("Save to library organization acceptance", [question], made);
			await openEditor(page, version);
			const dialog = await openSave(page, question.label);
			const organization = levelOf(dialog, "Organization");
			await expect(organization).toHaveAccessibleDescription(LEVEL_DESCRIPTION.organization);
			await organization.click();
			await expect(organization).toBeChecked();
			await groupOf(dialog).fill("Synthetic weather");
			const creates = readsNow(CREATE);
			await submitOf(dialog).click();
			await expect(dialog).toHaveCount(0);
			await expect(page.getByText(`${question.code} is in the Organization library`).first()).toBeVisible();
			await expectReads(CREATE, creates, 1);
			const variable = onlyVariable(question.code);
			expect(variable).toMatchObject({ level: "organization", siteId: null, revision: 1 });
			expect(variable.settings).toMatchObject({ exportColumn: question.id });
			await expect(sourceOf(page)).toContainText(sourceLine("Organization", question.code));
			await expect(sourceLink(page, question.code)).toHaveAttribute(
				"href",
				projectPath(`library/variables/${variable.id}`)
			);
		} finally {
			await discardDrafts(made);
			removeVariablesByCodePrefix(prefix);
		}
	});
});

test.describe("a project viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("sees no Save to library on the published version they can open", async ({ page }) => {
		await page.goto(projectPath(`forms/versions/${SEED.form.published}`));
		await expect(main(page).getByText(PUBLISHED_FOR_VIEWER)).toBeVisible();
		await expect(main(page).getByRole("region", { name: "Question settings" })).toBeVisible();
		await expect(saveTrigger(page)).toHaveCount(0);
	});
});
