import { expect, type Locator, type Page, test } from "@playwright/test";

import { ADDED_SOURCE, type RawDefinition } from "../src/features/forms/raw";
import { blankDefinition } from "../src/features/forms/starter";
import { FORM_SCHEMA_VERSION } from "../src/lib/forms/definition";
import { api } from "./support/api";
import { authFile } from "./support/auth";
import {
	expectAxeClean,
	expectReads,
	type LibraryOperation,
	putVariables,
	readsNow,
	removeVariables,
	removeVariablesByCodePrefix,
	siteIdOf,
	storedVariable,
	type SyntheticVariable,
	universalIdOf,
	variablesByCode
} from "./support/library";
import { manifest, orgPath, projectPath, SEED } from "./support/manifest";
import {
	focusInside,
	holdNextReply,
	hydrated,
	loseNextReply,
	noSidewaysScroll,
	showTheme,
	tabTo,
	watchActions,
	words
} from "./support/page";
import { scanRoute } from "./support/scan";

/**
 * Plan WEB-63 (LIBRARY-UI.md 4.3): a variable's own page, on a project's and on the organization's Library. Adding
 * a variable, changing it, seeing where it is used, and deleting it, by whoever its level allows; what each refusal
 * and each lost reply says; and that a variable is written once, never merged and never sent again by itself. Local
 * stack only.
 *
 * What the page writes is checked in the database and counted in the API's request log. Variables a test only
 * starts from are written straight into the local database with fixed identities (`7e630000-…`). Every code starts
 * with this run's prefix, and is removed by it afterwards even when a test stops part-way.
 */

const RUN = `W63v${Date.now().toString(36)}`;
const id = (n: number) => `7e630000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FIXTURE_IDS = Array.from({ length: 20 }, (_, index) => id(index + 1));
const NO_SUCH_ID = id(999);

/* Copy, as the components say it (VariableScreen.tsx unless noted). */
const STALE = "This variable changed since you opened it. Reload to see the latest.";
/** DeleteVariableDialog.tsx. */
const DELETE_STALE = "This variable changed since you opened it. Nothing was deleted. Reload to see the latest.";
const DELETE_DESCRIPTION = "Forms that already use this variable keep their copy. It cannot be brought back.";
/** write-result.ts. */
const GONE = "This variable is no longer in the library.";
const WOULD_BREAK = "This change would break another variable. Nothing was saved.";
const EDIT_NOTE = "Forms that already use this variable keep their copy. Only future use changes.";
const DELETE_LATER = "Save or discard your changes to delete this variable.";
const ORG_ONLY = "Only organization owners and admins can change Organization variables.";
const MANAGERS_ONLY = "Only project managers can change this variable.";
/** VariableDetails.tsx. */
const UNIVERSAL_ONLY = "Universal variables are the same for every organization and cannot be changed here.";
const LANDED = "Saved. Activity Maps confirmed it after the connection dropped.";
const FOUND = "A variable with this code is in the library. Check it is the one you saved before you use it.";
const CODE_PATTERN = "Start with a letter, then use letters, digits, - or _ (up to 100).";
const taken = (code: string) => `${code} is already a code in the Project library. Choose another code.`;

// Tests share the fixed identities, so each starts without the variables the one before it wrote.
test.beforeEach(() => removeVariables(FIXTURE_IDS));
test.afterAll(() => {
	removeVariablesByCodePrefix(RUN);
	removeVariables(FIXTURE_IDS);
});

/* ── Fixtures ─────────────────────────────────────────────────────────────── */

const ANSWERS = [
	{ code: "climb", label: "Climbing" },
	{ code: "run", label: "Running" },
	{ code: "rest", label: "Resting" }
];

function fixture(
	n: number,
	code: string,
	settings: Record<string, unknown> = {},
	where: "organization" | "project" | { site: string } = "project"
): SyntheticVariable {
	const { organizationId, projectId } = manifest();
	const site = typeof where === "object" ? where.site : undefined;
	return {
		id: id(n),
		level: site ? "site" : (where as "organization" | "project"),
		organizationId,
		...(where === "organization" ? {} : { projectId }),
		...(site ? { siteId: site } : {}),
		code,
		group: "Synthetic Play Details",
		section: "Play",
		settings: {
			label: `Synthetic question ${code}`,
			exportColumn: `${code}_column`,
			kind: "one",
			options: ANSWERS,
			source: "Synthetic local acceptance row",
			...settings
		}
	};
}

/** A display rule: shown when `parent` is answered "Climbing". */
const whenClimbing = (parent: SyntheticVariable) => ({
	dependsOn: { kind: "equals", question: parent.id, option: "climb" }
});

type Detail = { etag: string; group: string; section: string; settings: Record<string, unknown> };
const entity = (variableId: string) => `/v1/projects/${manifest().projectId}/library/variables/${variableId}`;

/** Someone else's change, through the API as the page would make it: the next revision, with a new label. */
async function changeElsewhere(variableId: string, label: string) {
	const { etag, group, section, settings } = await api<Detail>("manager", "GET", entity(variableId));
	const kept = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== null));
	await api("manager", "PUT", entity(variableId), { group, section, settings: { ...kept, label } }, etag);
}

/* ── The page ─────────────────────────────────────────────────────────────── */

/** Inside the main landmark: Next.js can still hold a hidden, streamed copy of the page outside it. */
const main = (page: Page) => page.getByRole("main");
const region = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });
const settingsOf = (page: Page) => region(page, "Settings");
const usageOf = (page: Page) => region(page, "Where it is used");
const field = (page: Page, name: string) => settingsOf(page).getByLabel(name, { exact: true });
const option = (page: Page, n: number) => field(page, `Options: option ${n}`);
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const title = (page: Page) => main(page).getByRole("heading", { level: 1 });
const variablePath = (variableId: string) => projectPath(`library/variables/${variableId}`);
const dialogOf = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
const note = (scope: Page | Locator, text: string) => scope.getByRole("status").filter({ hasText: text });

/** Opens a variable this person can change, and waits until its settings answer. */
async function openToEdit(page: Page, variable: SyntheticVariable, path = variablePath(variable.id)) {
	await page.goto(path);
	await expect(title(page)).toHaveText(variable.code);
	await hydrated(field(page, "Question Text"));
}

async function openDelete(page: Page, code: string): Promise<Locator> {
	await button(settingsOf(page), "Delete").click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(code);
	return dialog;
}

async function fillNew(page: Page, code: string, label = "Synthetic shade over the play space") {
	await field(page, "Code").fill(code);
	await field(page, "Question Text").fill(label);
	await field(page, "Data column").fill(`${code}_column`);
	await field(page, "Group").fill("Site specifics");
}

type Writes = { create: LibraryOperation; replace: LibraryOperation; remove: LibraryOperation };
const PROJECT_WRITES: Writes = {
	create: "createProjectLibraryVariables",
	replace: "replaceProjectLibraryVariable",
	remove: "deleteProjectLibraryVariable"
};
const ORG_WRITES: Writes = {
	create: "createOrgLibraryVariables",
	replace: "replaceOrgLibraryVariable",
	remove: "deleteOrgLibraryVariable"
};

/** From the open new-variable page: adds one, changes its answers, deletes it. One request for each. */
async function addChangeDelete(
	page: Page,
	{ code, level, writes, library }: { code: string; level: string; writes: Writes; library: string }
) {
	const creates = readsNow(writes.create);
	const replaces = readsNow(writes.replace);
	const removes = readsNow(writes.remove);
	await hydrated(field(page, "Code"));

	// Nothing typed: Save names the first problem, moves focus to its field and sends nothing.
	await button(page, "Save variable").click();
	await expect(field(page, "Code")).toBeFocused();
	await expect(field(page, "Code")).toHaveAccessibleDescription(CODE_PATTERN);
	await expectReads(writes.create, creates, 0);

	await fillNew(page, code);
	await expect(region(page, "What observers see")).toContainText("Synthetic shade over the play space");
	await button(page, "Save variable").click();
	await expect(title(page)).toHaveText(code);
	await expect(page.getByText(`${code} is in the ${level} library`).first()).toBeVisible();
	const [created, ...others] = variablesByCode(code);
	expect(others, "one variable was added").toEqual([]);
	expect(created).toMatchObject({
		level: level.toLowerCase(),
		group: "Site specifics",
		section: "Record",
		revision: 1,
		settings: { label: "Synthetic shade over the play space", exportColumn: `${code}_column`, source: ADDED_SOURCE }
	});
	await expect(page).toHaveURL(url => url.pathname === `${library}/variables/${created!.id}`);
	await expectReads(writes.create, creates, 1);

	// The code is fixed now; the answers are not.
	await hydrated(field(page, "Question Text"));
	await expect(field(page, "Code")).toHaveCount(0);
	await expect(settingsOf(page)).toContainText("Revision 1");
	await option(page, 1).fill("Yes, most of it");
	await button(settingsOf(page), "Add an option").click();
	await option(page, 3).fill("Not sure");
	await expect(settingsOf(page)).toContainText("Unsaved changes");
	await expect(settingsOf(page)).toContainText(EDIT_NOTE);
	await button(settingsOf(page), "Save").click();
	await expect(page.getByText(`${code} is saved`).first()).toBeVisible();
	await expect(settingsOf(page)).toContainText("Revision 2");
	await expect(button(settingsOf(page), "Save")).toHaveCount(0);
	const changed = storedVariable(created!.id);
	expect(changed?.revision).toBe(2);
	expect((changed?.settings.options as { label: string }[]).map(({ label }) => label)).toEqual([
		"Yes, most of it",
		"No",
		"Not sure"
	]);
	await expectReads(writes.replace, replaces, 1);

	const dialog = await openDelete(page, code);
	await expect(dialog).toHaveAccessibleName(`Delete ${code}?`);
	await expect(dialog).toHaveAccessibleDescription(DELETE_DESCRIPTION);
	await button(dialog, `Delete ${code}`).click();
	await expect(page).toHaveURL(url => url.pathname === library);
	await expect(page.getByText(`${code} is deleted`).first()).toBeVisible();
	expect(storedVariable(created!.id)).toBeNull();
	await expectReads(writes.remove, removes, 1);
}

/* ── A project manager ────────────────────────────────────────────────────── */

test.describe("a project manager", () => {
	test.use({ storageState: authFile("manager") });

	for (const level of ["Project", "Site"])
		test(`adds a ${level} variable from the Library page's filter, changes its answers and deletes it, with one request each`, async ({
			page
		}) => {
			test.setTimeout(240_000);
			const code = `${RUN}a${level}`;
			const site = siteIdOf(SEED.sites.fallCreek);
			const filter = level === "Project" ? "project" : `site-${site}`;
			await page.goto(projectPath(`library?level=${filter}`));
			await main(page).getByRole("link", { name: "New variable", exact: true }).click();
			await expect(page).toHaveURL(
				url => url.pathname === projectPath("library/variables/new") && url.searchParams.get("level") === filter
			);
			const levels = settingsOf(page).getByRole("radiogroup", { name: "Level" });
			await expect(
				levels.getByRole("radio", {
					name: level === "Project" ? "Project" : `Site · ${SEED.siteNames.fallCreek}`,
					exact: true
				})
			).toBeChecked();
			await expect(levels.getByRole("radio", { name: "Organization", exact: true })).toHaveCount(0);
			await addChangeDelete(page, { code, level, writes: PROJECT_WRITES, library: projectPath("library") });
		});

	test("without a level in the address, is asked for the level before anything else", async ({ page }) => {
		await page.goto(projectPath("library/variables/new"));
		await expect(settingsOf(page)).toContainText("Choose a level to see the rest of the settings.");
		await expect(field(page, "Code")).toHaveCount(0);
		await expect(button(page, "Save variable")).toHaveCount(0);
		const project = settingsOf(page).getByRole("radio", { name: "Project", exact: true });
		await hydrated(project);
		await project.click();
		await expect(field(page, "Code")).toBeVisible();
		await expect(button(page, "Save variable")).toBeVisible();
	});

	test("reads Organization and Universal variables with one line saying who can change them, and nothing that cannot act", async ({
		page
	}, testInfo) => {
		test.setTimeout(240_000);
		const shared = fixture(1, `${RUN}bOrg`, {}, "organization");
		putVariables([shared]);
		for (const { variableId, line, name } of [
			{ variableId: shared.id, line: ORG_ONLY, name: "library-variable-read-only" },
			{ variableId: universalIdOf("Age1"), line: UNIVERSAL_ONLY, name: "library-variable-universal" }
		]) {
			await page.goto(variablePath(variableId));
			await expect(settingsOf(page)).toContainText(line);
			await expect(settingsOf(page).locator("input, select, textarea, button")).toHaveCount(0);
			await expect(main(page).getByRole("button", { name: /\b(save|discard|delete|edit)\b/i })).toHaveCount(0);
			await scanRoute(page, testInfo, variablePath(variableId), { name, workspace: true });
		}
	});

	test("a display rule offers the variables its level allows and never itself, and is stored by identity", async ({
		page
	}) => {
		const fallCreek = { site: siteIdOf(SEED.sites.fallCreek) };
		const empty = { site: siteIdOf(SEED.sites.empty) };
		const org = fixture(1, `${RUN}cOrg`, {}, "organization");
		const project = fixture(2, `${RUN}cProject`);
		const own = fixture(3, `${RUN}cSite`, {}, fallCreek);
		const sibling = fixture(4, `${RUN}cSibling`, {}, fallCreek);
		const elsewhere = fixture(5, `${RUN}cElsewhere`, {}, empty);
		putVariables([org, project, own, sibling, elsewhere]);
		/** The codes of this test's variables, and Age1, that the rule offers. */
		const offered = async () => {
			await field(page, "Show this question").selectOption({ label: "Conditions" });
			const names = await field(page, "Earlier question").locator("option").allInnerTexts();
			return ["Age1", ...[org, project, own, sibling, elsewhere].map(({ code }) => code)].filter(code =>
				names.some(text => text.includes(`(${code}`))
			);
		};

		await openToEdit(page, project);
		expect(await offered(), "a Project variable's rule").toEqual(["Age1", org.code]);
		await button(settingsOf(page), "Discard").click();
		await openToEdit(page, own);
		expect(await offered(), "a Site variable's rule").toEqual(["Age1", org.code, project.code, sibling.code]);

		await field(page, "Earlier question").selectOption({
			label: `${String(project.settings.label)} (${project.code})`
		});
		await field(page, "Condition").selectOption({ label: "Equals" });
		await field(page, "Answer").selectOption({ label: "Running" });
		// The page names the parent by its code; its identity is never shown.
		await expect(main(page)).not.toContainText(project.id);
		await button(settingsOf(page), "Save").click();
		await expect(settingsOf(page)).toContainText("Revision 2");
		expect(storedVariable(own.id)?.settings.dependsOn).toEqual({
			kind: "all",
			of: [{ kind: "equals", question: project.id, option: "run" }]
		});
		// The parent's page now lists it, linked.
		await page.goto(variablePath(project.id));
		await expect(usageOf(page).getByRole("link", { name: new RegExp(words(own.code)) })).toHaveAttribute(
			"href",
			variablePath(own.id)
		);
	});

	test("a save made from an older copy changes nothing and keeps what was typed, until Reload is chosen", async ({
		page
	}) => {
		const shared = fixture(1, `${RUN}dStale`);
		putVariables([shared]);
		await openToEdit(page, shared);
		await field(page, "Question Text").fill("Mine");
		await changeElsewhere(shared.id, "Theirs");
		const replaces = readsNow(PROJECT_WRITES.replace);
		const actions = watchActions(page);
		await button(settingsOf(page), "Save").click();
		await expect(note(settingsOf(page), STALE)).toBeVisible();
		await actions.settled();
		expect(actions.sent(), "one save was sent").toBe(1);
		await expectReads(PROJECT_WRITES.replace, replaces, 0, 1);
		await expect(field(page, "Question Text")).toHaveValue("Mine");
		expect(storedVariable(shared.id)).toMatchObject({ revision: 2, settings: { label: "Theirs" } });
		await expect(button(settingsOf(page), "Save")).toHaveCount(0);
		await expect(settingsOf(page)).not.toContainText(DELETE_LATER);
		await expect(button(settingsOf(page), "Reload")).toBeFocused();

		await button(settingsOf(page), "Reload").click();
		const confirm = dialogOf(page, "Reload without your edits?");
		await button(confirm, "Reload").click();
		await expect(confirm).toHaveCount(0);
		await expect(field(page, "Question Text")).toHaveValue("Theirs");
		await expect(settingsOf(page)).toContainText("Revision 2");
		await expect(field(page, "Question Text")).toBeFocused();
	});

	test("a delete made from an older copy deletes nothing and shows the latest before it is offered again", async ({
		page
	}) => {
		const shared = fixture(1, `${RUN}eStale`);
		putVariables([shared]);
		await openToEdit(page, shared);
		await changeElsewhere(shared.id, "Theirs");
		const dialog = await openDelete(page, shared.code);
		await button(dialog, `Delete ${shared.code}`).click();
		await expect(note(dialog, DELETE_STALE)).toBeVisible();
		await expect(button(dialog, `Delete ${shared.code}`)).toHaveCount(0);
		expect(storedVariable(shared.id)?.revision).toBe(2);
		await button(dialog, "Reload").click();
		await expect(dialog).toHaveCount(0);
		await expect(field(page, "Question Text")).toHaveValue("Theirs");
		await button(await openDelete(page, shared.code), `Delete ${shared.code}`).click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
		expect(storedVariable(shared.id)).toBeNull();
	});

	test("a variable others need has no delete button, only what to change first", async ({ page }) => {
		const parent = fixture(1, `${RUN}fParent`);
		const ruled = fixture(2, `${RUN}fRule`, whenClimbing(parent));
		const follows = fixture(3, `${RUN}fFollows`, {
			options: undefined,
			dynamicFrom: {
				question: parent.id,
				sets: {
					climb: {
						code: "climb_kinds",
						exportColumn: `${RUN}fFollows_column`,
						label: "Climbing",
						options: ANSWERS.slice(0, 2)
					}
				}
			}
		});
		putVariables([parent, ruled, follows]);
		await openToEdit(page, parent);
		const dialog = await openDelete(page, parent.code);
		await expect(dialog).toHaveAccessibleName(`${parent.code} is still in use`);
		const rule = `${ruled.code}'s display rule needs this variable. Change that rule first.`;
		const answers = `${follows.code}'s answers follow this variable. Change ${follows.code} first.`;
		await expect(dialog.getByRole("listitem")).toHaveCount(2);
		await expect(dialog.getByRole("link", { name: rule })).toHaveAttribute("href", variablePath(ruled.id));
		await expect(dialog.getByRole("link", { name: answers })).toHaveAttribute("href", variablePath(follows.id));
		await expect(dialog.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
		await button(dialog, "Close").first().click();
		await expect(button(settingsOf(page), "Delete")).toBeFocused();
	});

	test("a variable that came to be needed while the dialog was open is refused by the library, which names what needs it", async ({
		page
	}) => {
		const parent = fixture(1, `${RUN}gParent`);
		const child = fixture(2, `${RUN}gChild`, whenClimbing(parent));
		putVariables([parent]);
		await openToEdit(page, parent);
		await expect(usageOf(page)).toContainText("No variable in this project uses it.");
		const dialog = await openDelete(page, parent.code);
		const removes = readsNow(PROJECT_WRITES.remove);
		putVariables([child]);
		await button(dialog, `Delete ${parent.code}`).click();
		await expect(dialog).toHaveAccessibleName(`${parent.code} is still in use`);
		await expect(dialog).toContainText("Other variables still use this variable. Nothing was deleted.");
		await expect(dialog).toContainText(`${child.code} uses this variable. Change ${child.code} first.`);
		await expect(dialog.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
		await expectReads(PROJECT_WRITES.remove, removes, 0, 1);
		expect(storedVariable(parent.id)).not.toBeNull();
	});

	test("removing an answer another variable's rule needs is refused, names it, and keeps the edits", async ({
		page
	}) => {
		const parent = fixture(1, `${RUN}hParent`);
		const child = fixture(2, `${RUN}hChild`, whenClimbing(parent));
		putVariables([parent, child]);
		await openToEdit(page, parent);
		await button(settingsOf(page), "Remove options option 1").click();
		await button(settingsOf(page), "Save").click();
		const refusal = note(settingsOf(page), WOULD_BREAK);
		await expect(refusal).toBeVisible();
		await expect(
			refusal.getByRole("link", { name: `${child.code} needs an answer this change removes.` })
		).toHaveAttribute("href", variablePath(child.id));
		await expect(option(page, 1)).toHaveValue("Running");
		await expect(settingsOf(page)).toContainText("Unsaved changes");
		expect(storedVariable(parent.id)).toMatchObject({ revision: 1, settings: { options: ANSWERS } });
	});

	test("a code the library already has is said on the field, before sending and when it was taken meanwhile", async ({
		page
	}) => {
		const first = fixture(1, `${RUN}iTaken`);
		const second = fixture(2, `${RUN}iLater`);
		putVariables([first]);
		await page.goto(projectPath("library/variables/new?level=project"));
		await hydrated(field(page, "Code"));
		const creates = readsNow(PROJECT_WRITES.create);
		await fillNew(page, first.code);
		await expect(field(page, "Code")).toHaveAccessibleDescription(taken(first.code));
		await button(page, "Save variable").click();
		await expect(field(page, "Code")).toBeFocused();
		await expectReads(PROJECT_WRITES.create, creates, 0);

		await fillNew(page, second.code);
		putVariables([second]);
		await button(page, "Save variable").click();
		await expect(field(page, "Code")).toHaveAccessibleDescription(taken(second.code));
		await expect(field(page, "Code")).toBeFocused();
		await expect(field(page, "Group")).toHaveValue("Site specifics");
		await expectReads(PROJECT_WRITES.create, creates, 0, 1);
		expect(variablesByCode(second.code).map(({ id: found }) => found)).toEqual([second.id]);
	});

	test("a save whose reply is lost is read back and confirmed, never sent again", async ({ page }) => {
		const shared = fixture(1, `${RUN}jLost`);
		putVariables([shared]);
		await openToEdit(page, shared);
		await field(page, "Question Text").fill("Reworded once");
		const replaces = readsNow(PROJECT_WRITES.replace);
		await loseNextReply(page);
		await button(settingsOf(page), "Save").click();
		await expect(note(settingsOf(page), LANDED)).toBeVisible();
		await expect(settingsOf(page)).toContainText("Revision 2");
		await expect(field(page, "Question Text")).toHaveValue("Reworded once");
		await expect(button(settingsOf(page), "Save")).toHaveCount(0);
		await expectReads(PROJECT_WRITES.replace, replaces, 1);
		expect(storedVariable(shared.id)?.revision).toBe(2);
	});

	test("a delete whose reply is lost says the variable is gone, on the dialog and then on the page", async ({
		page
	}) => {
		const shared = fixture(1, `${RUN}kLost`);
		putVariables([shared]);
		await openToEdit(page, shared);
		const dialog = await openDelete(page, shared.code);
		const removes = readsNow(PROJECT_WRITES.remove);
		await loseNextReply(page);
		await button(dialog, `Delete ${shared.code}`).click();
		await expect(note(dialog, GONE)).toBeVisible();
		await expectReads(PROJECT_WRITES.remove, removes, 1);
		expect(storedVariable(shared.id)).toBeNull();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(note(settingsOf(page), GONE)).toBeVisible();
		const back = settingsOf(page).getByRole("link", { name: "Back to Library" });
		await expect(back).toBeFocused();
		await expect(button(settingsOf(page), "Delete")).toHaveCount(0);
		await back.click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
	});

	test("a new variable whose reply is lost is shown to check and opened only when asked; leaving says it may be there", async ({
		page
	}) => {
		const code = `${RUN}lLost`;
		await page.goto(projectPath("library/variables/new?level=project"));
		await hydrated(field(page, "Code"));
		await fillNew(page, code);
		const creates = readsNow(PROJECT_WRITES.create);
		await loseNextReply(page);
		await button(page, "Save variable").click();
		await expect(note(settingsOf(page), FOUND)).toBeVisible();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library/variables/new"));
		await settingsOf(page).getByRole("link", { name: "Cancel" }).click();
		const leaving = dialogOf(page, "Leave without saving this variable?");
		await expect(leaving).toContainText("check the Library page before you add this variable again");
		await button(leaving, "Keep editing").click();
		await button(settingsOf(page), `Open ${code}`).click();
		await expect(title(page)).toHaveText(code);
		await expectReads(PROJECT_WRITES.create, creates, 1);
		expect(variablesByCode(code)).toHaveLength(1);
	});

	test("lists the saved forms that copy it; deleting it leaves their question as it was, marked as no longer in the library", async ({
		page
	}) => {
		test.setTimeout(180_000);
		const shared = fixture(1, `${RUN}mUsed`);
		putVariables([shared]);
		const form = `${RUN}m`.toLowerCase();
		const version = `${form}-v1`;
		const versionPath = `/v1/projects/${manifest().projectId}/form-versions/${version}`;
		const blank = blankDefinition(form, "Synthetic library usage form");
		const copy = {
			id: String(shared.settings.exportColumn),
			code: shared.code,
			exportColumn: shared.settings.exportColumn,
			act: "Play",
			label: shared.settings.label,
			kind: "one",
			options: ANSWERS,
			columns: 2,
			source: ADDED_SOURCE,
			librarySource: {
				variableId: shared.id,
				level: "project",
				code: shared.code,
				copiedRevision: 1,
				copiedAt: "2026-12-01T12:00:00Z",
				edited: false
			}
		};
		await api("manager", "POST", `/v1/projects/${manifest().projectId}/forms`, {
			code: form,
			name: "Synthetic library usage form",
			schema_version: FORM_SCHEMA_VERSION,
			definition: { ...blank, questions: [copy, ...blank.questions] }
		});
		const stored = () => api<{ etag: string; definition: RawDefinition }>("manager", "GET", versionPath);
		try {
			await openToEdit(page, shared);
			await expect(usageOf(page)).toContainText("Used in 1 saved form in this project.");
			await expect(usageOf(page)).toContainText("Synthetic library usage form");
			await expect(usageOf(page).getByRole("link", { name: version, exact: true })).toHaveAttribute(
				"href",
				projectPath(`forms/versions/${version}`)
			);
			const before = (await stored()).definition.questions;
			await button(await openDelete(page, shared.code), `Delete ${shared.code}`).click();
			await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
			expect((await stored()).definition.questions, "the form keeps its copy and its tag").toEqual(before);
			await page.goto(projectPath(`forms/versions/${version}`));
			const source = main(page).getByRole("group", { name: "Library source" });
			await expect(source).toContainText(`${shared.code} · no longer in the library`);
		} finally {
			await api("manager", "DELETE", versionPath, undefined, (await stored()).etag);
		}
	});

	test("an address with no such variable says so with the way back; one that cannot name a variable is not a page", async ({
		page
	}, testInfo) => {
		await scanRoute(page, testInfo, variablePath(NO_SUCH_ID), { name: "library-variable-gone", workspace: true });
		await expect(main(page)).toContainText("This variable is not in the library");
		await expect(main(page).getByRole("link", { name: "Back to Library" })).toHaveAttribute(
			"href",
			projectPath("library")
		);
		await page.goto(variablePath("not-a-variable"));
		await expect(page.getByRole("heading", { name: /This page is not on the map/ })).toBeVisible();
	});

	test("works from the keyboard: Tab reaches Save, Enter saves, the delete dialog holds focus and Escape returns it", async ({
		page
	}) => {
		const shared = fixture(1, `${RUN}nKeys`);
		putVariables([shared]);
		await openToEdit(page, shared);
		await field(page, "Question Text").focus();
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type("Reworded from the keyboard");
		await tabTo(page, button(settingsOf(page), "Save"), 40);
		await page.keyboard.press("Enter");
		await expect(settingsOf(page)).toContainText("Revision 2");
		expect(storedVariable(shared.id)?.settings.label).toBe("Reworded from the keyboard");

		const trigger = button(settingsOf(page), "Delete");
		await tabTo(page, trigger, 80);
		await page.keyboard.press("Enter");
		const dialog = dialogOf(page, `Delete ${shared.code}?`);
		await expect(dialog).toBeVisible();
		for (let step = 0; step < 6; step += 1) {
			await page.keyboard.press("Tab");
			expect(await focusInside(dialog), "focus stays in the dialog").toBe(true);
		}
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(trigger).toBeFocused();
		expect(storedVariable(shared.id)).not.toBeNull();
	});

	test("asks before unsaved edits are lost: keep editing, save and leave, or leave without saving", async ({
		page
	}) => {
		const shared = fixture(1, `${RUN}oLeave`);
		putVariables([shared]);
		await openToEdit(page, shared);
		const crumb = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Library" });
		const asking = dialogOf(page, "Save your changes first?");
		await field(page, "Question Text").fill("Kept on leaving");
		await expect(settingsOf(page)).toContainText(DELETE_LATER);
		await expect(button(settingsOf(page), "Delete")).toHaveCount(0);
		await crumb.click();
		await button(asking, "Keep editing").click();
		await expect(field(page, "Question Text")).toHaveValue("Kept on leaving");
		await crumb.click();
		await button(asking, "Save and leave").click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
		expect(storedVariable(shared.id)).toMatchObject({ revision: 2, settings: { label: "Kept on leaving" } });

		await openToEdit(page, shared);
		await field(page, "Question Text").fill("Never saved");
		await crumb.click();
		await button(asking, "Leave without saving").click();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
		expect(storedVariable(shared.id)?.revision).toBe(2);
	});

	test("an answer that arrives late loses nothing: Keep editing cancels the leave, and the delete dialog waits for its delete", async ({
		page
	}) => {
		const shared = fixture(1, `${RUN}uLate`);
		putVariables([shared]);
		await openToEdit(page, shared);
		const crumb = page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Library" });
		const asking = dialogOf(page, "Save your changes first?");
		await field(page, "Question Text").fill("Saved while leaving");
		await crumb.click();
		const answerSave = await holdNextReply(page);
		await button(asking, "Save and leave").click();
		await expect.poll(() => storedVariable(shared.id)?.revision, { message: "the save landed" }).toBe(2);
		await page.keyboard.press("Escape");
		await expect(asking).toHaveCount(0);
		await field(page, "Question Text").fill("Typed after that");
		answerSave();
		await expect(page.getByText("Your newer edits are not saved yet.").first()).toBeVisible();
		await expect(page).toHaveURL(url => url.pathname === variablePath(shared.id));
		await expect(field(page, "Question Text")).toHaveValue("Typed after that");
		await expect(settingsOf(page)).toContainText("Unsaved changes");
		await page.unroute("**/*");
		await button(settingsOf(page), "Save").click();
		await expect(settingsOf(page)).toContainText("Revision 3");
		expect(storedVariable(shared.id)?.settings.label).toBe("Typed after that");

		const dialog = await openDelete(page, shared.code);
		const answerDelete = await holdNextReply(page);
		await button(dialog, `Delete ${shared.code}`).click();
		await expect.poll(() => storedVariable(shared.id), { message: "the delete landed" }).toBeNull();
		await page.keyboard.press("Escape");
		await button(dialog, "Keep the variable").click();
		await expect(dialog, "nothing can be typed on a page about to be left").toBeVisible();
		answerDelete();
		await expect(page).toHaveURL(url => url.pathname === projectPath("library"));
		await expect(page.getByText(`${shared.code} is deleted`).first()).toBeVisible();
		await page.unroute("**/*");
	});

	test("fits every width with the longest code and is axe-clean in Day and Dusk, dialogs and problems included", async ({
		page
	}, testInfo) => {
		test.setTimeout(300_000);
		const long = fixture(1, `${RUN}p`.padEnd(100, "W"), { exportColumn: `${RUN}p_column` });
		const child = fixture(2, `${RUN}pChild`, whenClimbing(long));
		const free = fixture(3, `${RUN}pFree`);
		putVariables([long, child, free]);
		await scanRoute(page, testInfo, variablePath(free.id), { name: "library-variable-edit", workspace: true });
		await scanRoute(page, testInfo, projectPath("library/variables/new?level=project"), {
			name: "library-variable-new",
			workspace: true
		});
		const own = page.viewportSize()!;
		for (const width of own.width >= 1024 ? [own.width, 1024, 768] : [own.width]) {
			await page.setViewportSize({ width, height: own.height });
			for (const theme of ["day", "dusk"] as const) {
				const at = `at ${width} in ${theme}`;
				await page.goto(variablePath(long.id));
				await showTheme(page, theme);
				await hydrated(field(page, "Question Text"));
				await noSidewaysScroll(page, `a variable with a 100-character code ${at}`);
				await expectAxeClean(page, `the variable page ${at}`);
				await expect(await openDelete(page, long.code)).toHaveAccessibleName(`${long.code} is still in use`);
				await noSidewaysScroll(page, `the still-in-use dialog ${at}`);
				await expectAxeClean(page, `the still-in-use dialog ${at}`);

				await openToEdit(page, free);
				await openDelete(page, free.code);
				await noSidewaysScroll(page, `the delete dialog ${at}`);
				await expectAxeClean(page, `the delete dialog ${at}`);

				await page.goto(projectPath("library/variables/new?level=project"));
				await hydrated(field(page, "Code"));
				await button(page, "Save variable").click();
				await expect(field(page, "Code")).toBeFocused();
				await noSidewaysScroll(page, `a new variable with problems ${at}`);
				await expectAxeClean(page, `a new variable with problems ${at}`);
			}
		}
	});
});

/* ── The organization's owners and admins ─────────────────────────────────── */

test.describe("an organization admin", () => {
	test.use({ storageState: authFile("admin") });

	test("adds, changes and deletes an Organization variable on the organization's Library page", async ({ page }) => {
		test.setTimeout(240_000);
		await page.goto(orgPath("library"));
		await main(page).getByRole("link", { name: "New variable", exact: true }).click();
		await expect(page).toHaveURL(url => url.pathname === orgPath("library/variables/new"));
		await expect(settingsOf(page)).toContainText("Every project in this organization can use it.");
		await addChangeDelete(page, {
			code: `${RUN}qOrg`,
			level: "Organization",
			writes: ORG_WRITES,
			library: orgPath("library")
		});
	});
});

test.describe("an organization owner", () => {
	test.use({ storageState: authFile("owner") });

	test("changes an Organization variable from a project's page and stays in that project", async ({ page }) => {
		const shared = fixture(1, `${RUN}rOrg`, {}, "organization");
		putVariables([shared]);
		await openToEdit(page, shared);
		await field(page, "Question Text").fill("Reworded for every project");
		const replaces = readsNow(PROJECT_WRITES.replace);
		await button(settingsOf(page), "Save").click();
		await expect(settingsOf(page)).toContainText("Revision 2");
		await expect(page).toHaveURL(url => url.pathname === variablePath(shared.id));
		await expectReads(PROJECT_WRITES.replace, replaces, 1);
		expect(storedVariable(shared.id)?.settings.label).toBe("Reworded for every project");
	});

	test("deleting an Organization variable a project's variable needs is refused, and says where that variable is", async ({
		page
	}) => {
		// The organization's page does not list project variables, so only the refusal can name this one.
		const parent = fixture(1, `${RUN}sOrg`, {}, "organization");
		const child = fixture(2, `${RUN}sChild`, whenClimbing(parent));
		putVariables([parent, child]);
		await openToEdit(page, parent, orgPath(`library/variables/${parent.id}`));
		await expect(usageOf(page)).toContainText("Variables in projects are not listed here.");
		const dialog = await openDelete(page, parent.code);
		await button(dialog, `Delete ${parent.code}`).click();
		await expect(dialog).toHaveAccessibleName(`${parent.code} is still in use`);
		await expect(dialog).toContainText(
			`${child.code} uses this variable. Change ${child.code} first. It is in one of this organization's projects.`
		);
		await button(dialog, "Close").first().click();

		await button(settingsOf(page), "Remove options option 1").click();
		await button(settingsOf(page), "Save").click();
		await expect(note(settingsOf(page), WOULD_BREAK)).toContainText(
			`${child.code} needs an answer this change removes. It is in one of this organization's projects.`
		);
		expect(storedVariable(parent.id)?.revision).toBe(1);
	});
});

/* ── A project viewer ─────────────────────────────────────────────────────── */

test.describe("a project viewer", () => {
	test.use({ storageState: authFile("viewer") });

	test("reads a Project variable without a control to change it, and is not offered New variable", async ({
		page
	}) => {
		const shared = fixture(1, `${RUN}tView`);
		putVariables([shared]);
		await page.goto(variablePath(shared.id));
		await expect(title(page)).toHaveText(shared.code);
		await expect(settingsOf(page)).toContainText(MANAGERS_ONLY);
		await expect(settingsOf(page).locator("input, select, textarea, button")).toHaveCount(0);
		await expect(usageOf(page)).toContainText("No form you can open in this project uses it yet.");
		await page.goto(projectPath("library"));
		await expect(region(page, "Variables")).toBeVisible();
		await expect(main(page).getByRole("link", { name: "New variable" })).toHaveCount(0);
		// The code in the list opens the variable's own page.
		await page.goto(projectPath("library?level=project"));
		await main(page)
			.getByRole("link", { name: new RegExp(`^${words(shared.code)}`) })
			.filter({ visible: true })
			.click();
		await expect(page).toHaveURL(url => url.pathname === variablePath(shared.id));
	});
});
