import type { RawDefinition, RawQuestion } from "@/features/forms/raw";
import { libraryCopy } from "@/features/library/pick";
import type { Library, LibraryEntry, LibraryVariable } from "@/features/library/schema";

/**
 * Made-up library rows for the dev-only panel specimen: no API and no workspace behind them. They follow the
 * shapes of the Universal starters (Age1 and Age2 sharing Child_AgeRange, PlayType1 with two dependants)
 * plus a Climate row, one Project row and one site's row, so every row state can be seen.
 */

const ORG = "7e750000-0000-4000-8000-0000000000aa";
const PROJECT = "7e750000-0000-4000-8000-0000000000bb";
const FALL_CREEK = "7e750000-0000-4000-8000-0000000000c1";
const STEWART = "7e750000-0000-4000-8000-0000000000c2";
const id = (n: number) => `7e750000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SOURCE = "Specimen row, not from any workbook";

function row(
	n: number,
	code: string,
	group: string,
	section: LibraryVariable["section"],
	settings: Omit<LibraryVariable["settings"], "source">,
	more: { level?: LibraryVariable["level"]; site?: string; used?: number; revision?: number } = {}
): LibraryEntry {
	const level = more.level ?? "universal";
	return {
		variable: {
			id: id(n),
			level,
			organization_id: level === "universal" ? null : ORG,
			project_id: level === "project" || level === "site" ? PROJECT : null,
			site_id: more.site ?? null,
			code,
			group,
			section,
			revision: more.revision ?? 1,
			settings: { ...settings, source: SOURCE }
		},
		used_in_forms: more.used ?? 0,
		can_edit: level !== "universal"
	};
}

const PLAY_TYPE = id(3);

export const SPECIMEN_LIBRARY: Library = {
	context: { organization_id: ORG, project_id: PROJECT },
	sites: [
		{ id: FALL_CREEK, code: "FC", name: "Fall Creek" },
		{ id: STEWART, code: "SP", name: "Stewart Park" }
	],
	variables: [
		row(
			1,
			"Age1",
			"Target Child Details",
			"Child",
			{
				label: "Child Age range",
				hint: "Choose the most fitting range",
				exportColumn: "Child_AgeRange",
				kind: "one",
				options: [
					{ code: "age_0_2", label: "0-2 yrs" },
					{ code: "age_3_5", label: "3-5 yrs" },
					{ code: "age_6_12", label: "6-12 yrs" }
				]
			},
			{ used: 2, revision: 2 }
		),
		row(2, "Age2", "Target Child Details", "Child", {
			label: "Child Age Range (broad)",
			exportColumn: "Child_AgeRange",
			kind: "one",
			options: [
				{ code: "age_0_5", label: "0-5 yrs" },
				{ code: "age_6_12", label: "6-12 yrs" }
			]
		}),
		row(
			3,
			"PlayType1",
			"Play Type Details",
			"Play",
			{
				label: "Primary Play Type 1",
				exportColumn: "Play_Type_1",
				kind: "one",
				options: [
					{ code: "physical", label: "Physical" },
					{ code: "imaginative", label: "Imaginative" }
				]
			},
			{ used: 1 }
		),
		row(4, "ClimbHeight1", "Play Type Details", "Play", {
			label: "Climbing height",
			exportColumn: "Climb_Height",
			kind: "one",
			options: [
				{ code: "low", label: "Low" },
				{ code: "high", label: "High" }
			],
			dependsOn: { kind: "equals", question: PLAY_TYPE, option: "physical" },
			openedBy: "Shown because the play is physical"
		}),
		row(5, "PlaySub1", "Play Type Details", "Play", {
			label: "Play subtype",
			exportColumn: "Play_Subtype",
			kind: "one",
			dynamicFrom: {
				question: PLAY_TYPE,
				sets: {
					physical: {
						code: "physical_kinds",
						exportColumn: "Play_Subtype",
						label: "Physical",
						options: [
							{ code: "running", label: "Running" },
							{ code: "climbing", label: "Climbing" }
						]
					}
				}
			}
		}),
		row(6, "Climate3", "Climate Conditions", "Climate", {
			label: "Shade conditions",
			exportColumn: "Shade",
			kind: "one",
			options: [
				{ code: "sun", label: "Full sun" },
				{ code: "shade", label: "Full shade" }
			]
		}),
		row(7, "Clothing1", "Target Child Details", "Child", {
			label: "Target Child Clothing Color/Description",
			exportColumn: "Child_Clothing",
			kind: "text",
			maxLength: 200
		}),
		row(
			8,
			"Gate1",
			"Site specifics",
			"Setting",
			{
				label: "Main gate open",
				exportColumn: "Gate_Open",
				kind: "one",
				options: [
					{ code: "yes", label: "Yes" },
					{ code: "no", label: "No" }
				]
			},
			{ level: "project" }
		),
		row(
			9,
			"Creek1",
			"Site specifics",
			"Setting",
			{
				label: "Creek water level",
				exportColumn: "Creek_Level",
				kind: "one",
				options: [
					{ code: "low", label: "Low" },
					{ code: "high", label: "High" }
				]
			},
			{ level: "site", site: FALL_CREEK }
		)
	]
};

const byCode = (code: string) => SPECIMEN_LIBRARY.variables.find(entry => entry.variable.code === code)!.variable;

const COPIED_AT = "2026-12-01T15:00:00.000Z";

/** A draft that already holds a copy of Age1, so Age2 is blocked and Age1 shows "In this form". */
export function specimenDraft(): RawDefinition {
	const age1 = libraryCopy(byCode("Age1"), COPIED_AT);
	const notes: RawQuestion = {
		id: "notes",
		code: "notes",
		exportColumn: "notes",
		act: "Record",
		label: "Notes",
		kind: "text",
		maxLength: 500,
		source: "Added in Activity Mapper — no workbook row"
	};
	return {
		columnNaming: "questionId",
		version: "specimen-v1",
		title: "Library panel specimen",
		summary: "A made-up draft for the dev specimen.",
		source: "Dev specimen",
		status: "draft",
		inclusion: "Made up for the specimen.",
		questions: [{ ...age1, librarySource: { ...age1.librarySource!, copiedRevision: 1 } }, notes]
	} as RawDefinition;
}

/** Source tags for each state of the source line. */
export const SPECIMEN_TAGS = {
	found: {
		variableId: id(1),
		level: "universal",
		code: "Age1",
		copiedRevision: 1,
		copiedAt: COPIED_AT,
		edited: false
	},
	edited: {
		variableId: id(3),
		level: "universal",
		code: "PlayType1",
		copiedRevision: 1,
		copiedAt: COPIED_AT,
		edited: true
	},
	site: { variableId: id(9), level: "site", code: "Creek1", copiedRevision: 1, copiedAt: COPIED_AT, edited: false },
	gone: { variableId: id(99), level: "project", code: "Gate0", copiedRevision: 3, copiedAt: COPIED_AT, edited: false }
} as const;
