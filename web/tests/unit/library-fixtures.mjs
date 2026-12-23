/**
 * Library variables and drafts for the "Add from library" and source-tag tests, in the style of
 * library-pick.test.mjs: Age1 and Age2 share a data column, Climb1's display rule and PlaySub1's answer
 * options both need PlayType1, and Climate3 is a zone question.
 */
import { PROJECT, uuid } from "./fixtures.mjs";

export const ORG = uuid(1);
export const NOW = "2026-12-12T15:00:00.000Z";
export const SITE = { id: uuid(700), code: "fall-creek", name: "Fall Creek" };

export function variable(id, code, settings, more = {}) {
	const level = more.level ?? "universal";
	return {
		id,
		level,
		organization_id: level === "universal" ? null : ORG,
		project_id: level === "project" || level === "site" ? PROJECT : null,
		site_id: level === "site" ? (more.site ?? SITE.id) : null,
		code,
		group: more.group ?? "Target Child Details",
		section: more.section ?? "Child",
		revision: more.revision ?? 1,
		settings: { source: "Variable Library.xlsx · B61", ...settings }
	};
}

export const AGE1 = variable(uuid(101), "Age1", {
	label: "Child Age range",
	hint: "Choose most appropriate range",
	exportColumn: "Child_AgeRange",
	kind: "one",
	options: [
		{ code: "age_0_2", label: "0-2 yrs" },
		{ code: "age_3_5", label: "3-5 yrs" }
	]
});
export const AGE2 = variable(uuid(102), "Age2", {
	label: "Child Age Range",
	exportColumn: "Child_AgeRange",
	kind: "one",
	options: [
		{ code: "age_0_5", label: "0-5 yrs" },
		{ code: "age_6_12", label: "6-12 yrs" }
	]
});
export const PLAY_TYPE = variable(
	uuid(103),
	"PlayType1",
	{
		label: "Primary Play Type 1",
		exportColumn: "Play_Type_1",
		kind: "one",
		options: [
			{ code: "physical", label: "Physical" },
			{ code: "imaginative", label: "Imaginative" }
		]
	},
	{ group: "Play Type Details", section: "Play" }
);
export const SHADE = variable(
	uuid(104),
	"Climate3",
	{
		label: "Shade conditions",
		exportColumn: "Shade",
		kind: "one",
		options: [
			{ code: "sun", label: "Full sun" },
			{ code: "shade", label: "Full shade" }
		]
	},
	{ group: "Climate Conditions", section: "Climate" }
);
/** Same code as Universal Age1 on the project's own level: a different variable on its own data column. */
export const PROJECT_AGE1 = variable(
	uuid(301),
	"Age1",
	{
		label: "Child age (project wording)",
		exportColumn: "Project_Age",
		kind: "one",
		options: [
			{ code: "young", label: "Younger than five" },
			{ code: "older", label: "Five or older" }
		]
	},
	{ level: "project" }
);
/** A display rule on PlayType1. */
export const RULE = variable(
	uuid(130),
	"Climb1",
	{
		label: "Climbing height",
		exportColumn: "Climb_Height",
		kind: "text",
		dependsOn: { kind: "equals", question: PLAY_TYPE.id, option: "physical" },
		openedBy: "Shown because the play is physical"
	},
	{ section: "Child" }
);
/** Answer options that follow PlayType1. */
export const FOLLOWS = variable(
	uuid(131),
	"PlaySub1",
	{
		label: "Play subtype",
		exportColumn: "Play_Subtype",
		kind: "one",
		dynamicFrom: {
			question: PLAY_TYPE.id,
			sets: {
				physical: {
					code: "physical_kinds",
					exportColumn: "Play_Subtype",
					label: "Physical",
					options: [{ code: "run", label: "Running" }]
				}
			}
		}
	},
	{ group: "Play Type Details", section: "Play" }
);

export const byIdOf = variables => new Map(variables.map(entry => [entry.id, entry]));
export const BY_ID = byIdOf([AGE1, AGE2, PLAY_TYPE, SHADE, PROJECT_AGE1, RULE, FOLLOWS]);

/** A library read's row. */
export function entry(variable, usedInForms = 0) {
	return { variable, used_in_forms: usedInForms, can_edit: false };
}

/** The project's library read. */
export function library(variables, sites = []) {
	return {
		context: { organization_id: ORG, project_id: PROJECT },
		sites,
		variables: variables.map(item => (item.variable ? item : entry(item)))
	};
}

export function question(id, act, more = {}) {
	return {
		id,
		code: more.code ?? id,
		exportColumn: more.exportColumn ?? id,
		act,
		label: more.label ?? `Question ${id}`,
		kind: more.kind ?? "text",
		...(more.kind === "one" || more.kind === "many"
			? {
					options: [
						{ code: "yes", label: "Yes" },
						{ code: "no", label: "No" }
					]
				}
			: {}),
		source: "Added in Activity Mapper — no workbook row",
		...more.extra
	};
}

export function draft(questions) {
	return {
		columnNaming: "questionId",
		version: "test-v2",
		title: "Test form",
		summary: "A form for the copy rules.",
		source: "Unit test",
		status: "draft",
		inclusion: "Included for the test.",
		questions
	};
}

export const PLAY_FORM = draft([
	question("target_child", "Child", { label: "Target child" }),
	question("play_kind", "Play", { label: "Play kind", kind: "one" }),
	question("notes", "Record", { label: "Notes" })
]);

/** A draft whose only question is in the Record section, which every form shares. */
export const RECORD_ONLY = draft([question("notes", "Record", { label: "Notes" })]);

/** The saved provenance of a copy of `variable`. */
export function sourceTag(variable, more = {}) {
	return {
		variableId: variable.id,
		level: variable.level,
		code: variable.code,
		copiedRevision: variable.revision,
		copiedAt: NOW,
		edited: false,
		...more
	};
}
