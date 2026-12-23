import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import { load } from "./support.mjs";

const {
	DEFAULT_VIEW,
	emptyLevelText,
	filterEntries,
	groupSlug,
	hasFilters,
	levelChips,
	levelCount,
	levelLabel,
	libraryGroups,
	libraryQuery,
	optionGroups,
	parseLibraryView,
	recordParams,
	ruleText,
	SEARCH_MAX,
	sortedEntries,
	sortedSites,
	variableFacts
} = await load("features/library/model.ts");
const { librarySchema } = await load("features/library/schema.ts");

const ORG = uuid(1);
const PROJECT = uuid(2);
const FALL_CREEK = { id: uuid(31), code: "fall-creek", name: "Fall Creek" };
const EMPTY_SITE = { id: uuid(30), code: "empty-site", name: "Empty site" };
const SITES = [FALL_CREEK, EMPTY_SITE];

function entry(id, level, code, settings, more = {}) {
	return {
		variable: {
			id,
			level,
			organization_id: level === "universal" ? null : ORG,
			project_id: level === "project" || level === "site" ? PROJECT : null,
			site_id: more.site_id ?? null,
			code,
			group: more.group ?? "Target Child Details",
			section: more.section ?? "Child",
			revision: 1,
			settings: { source: "Workbook · B1", ...settings }
		},
		used_in_forms: 0,
		can_edit: level !== "universal"
	};
}

const AGES = [
	{ code: "age_0_2", label: "0-2 yrs" },
	{ code: "age_3_5", label: "3-5 yrs" }
];
const UNIVERSAL_AGE1 = entry(uuid(101), "universal", "Age1", {
	label: "Child Age range",
	exportColumn: "Child_AgeRange",
	kind: "one",
	options: AGES
});
const UNIVERSAL_AGE2 = entry(uuid(102), "universal", "Age2", {
	label: "Child Age Range",
	exportColumn: "Child_AgeRange",
	kind: "one",
	options: [{ code: "age_0_5", label: "0-5 yrs" }]
});
const UNIVERSAL_AGE10 = entry(uuid(110), "universal", "Age10", {
	label: "Teen age",
	exportColumn: "Teen_Age",
	kind: "number"
});
const PLAY_TYPE = entry(
	uuid(103),
	"universal",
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
const ORG_NOTE = entry(
	uuid(201),
	"organization",
	"LabNote",
	{ label: "Lab nóte", exportColumn: "Lab_Note", kind: "text", maxLength: 200 },
	{ group: "Lab Ops", section: "Record" }
);
/** The same code as Universal Age1, on the project's own level: a separate variable. */
const PROJECT_AGE1 = entry(uuid(301), "project", "Age1", {
	label: "Child age (project wording)",
	exportColumn: "Project_Age",
	kind: "one",
	options: [{ code: "young", label: "Younger than five" }]
});
const SITE_SURFACE = entry(
	uuid(401),
	"site",
	"Surface1",
	{
		label: "Surface under the play event",
		exportColumn: "Surface",
		kind: "many",
		options: [{ code: "grass", label: "Grass" }]
	},
	{ site_id: FALL_CREEK.id, group: "Café Surfaces", section: "Setting" }
);
const DEPENDENT = entry(
	uuid(302),
	"project",
	"PlayDetail1",
	{
		label: "Physical play detail",
		exportColumn: "Physical_Detail",
		kind: "text",
		dependsOn: {
			kind: "all",
			of: [
				{ kind: "equals", question: PLAY_TYPE.variable.id, option: "physical" },
				{ kind: "answered", question: uuid(999) }
			]
		}
	},
	{ group: "Play Type Details", section: "Play" }
);
const DYNAMIC = entry(
	uuid(303),
	"project",
	"PlaySub1",
	{
		label: "Play subtype",
		exportColumn: "Play_Subtype",
		kind: "one",
		dynamicFrom: {
			question: PLAY_TYPE.variable.id,
			sets: {
				physical: {
					code: "physical",
					exportColumn: "Physical_Subtype",
					label: "Physical",
					options: [{ code: "climbing", label: "Climbing frame" }]
				}
			}
		}
	},
	{ group: "Play Type Details", section: "Play" }
);

const ENTRIES = [
	SITE_SURFACE,
	PROJECT_AGE1,
	DEPENDENT,
	DYNAMIC,
	ORG_NOTE,
	UNIVERSAL_AGE10,
	UNIVERSAL_AGE2,
	UNIVERSAL_AGE1,
	PLAY_TYPE
];
const GROUPS = libraryGroups(ENTRIES);
const PROJECT_CONTEXT = { scope: "project", sites: SITES, groups: GROUPS };
const ORG_CONTEXT = { scope: "organization", sites: [], groups: GROUPS };
const view = (patch = {}) => ({ ...DEFAULT_VIEW, ...patch });
const parse = (query, context = PROJECT_CONTEXT) => parseLibraryView(new URLSearchParams(query), context);
const codes = entries => entries.map(({ variable }) => `${variable.level}:${variable.code}`);

test("the address keeps each filter this page can show", () => {
	assert.deepEqual(parse(""), DEFAULT_VIEW);
	assert.deepEqual(parse("level=universal&group=target-child-details&format=one&q=%20age%20range%20"), {
		level: "universal",
		group: "target-child-details",
		format: "one",
		q: "age range"
	});
	assert.equal(parse(`level=site-${EMPTY_SITE.id}`).level, `site-${EMPTY_SITE.id}`, "a site with no variables");
	assert.equal(parse("level=project").level, "project");
});

test("the address leaves out what this page cannot show", () => {
	assert.equal(parse(`level=site-${uuid(77)}`).level, "all", "a site of another project");
	assert.equal(parse("level=site-").level, "all");
	assert.equal(parse("level=everything").level, "all");
	assert.equal(parse("group=no-such-group").group, null);
	assert.equal(parse("format=checkbox").format, null);
	assert.equal(parse("q=" + "x".repeat(SEARCH_MAX + 50)).q.length, SEARCH_MAX);
	assert.equal(parse("level=project", ORG_CONTEXT).level, "all", "the organization page has no Project level");
	assert.equal(parse(`level=site-${FALL_CREEK.id}`, ORG_CONTEXT).level, "all");
	assert.equal(parse("level=organization", ORG_CONTEXT).level, "organization");
});

test("Next's searchParams object reads like the address, first value of a repeated key", () => {
	const reader = recordParams({ level: ["project", "universal"], q: "age" });
	assert.deepEqual(parseLibraryView(reader, PROJECT_CONTEXT), view({ level: "project", q: "age" }));
});

test("a view goes to the address and back unchanged", () => {
	const views = [
		DEFAULT_VIEW,
		view({ level: "universal" }),
		view({ level: `site-${FALL_CREEK.id}`, group: "cafe-surfaces", format: "many", q: "grass & sand" }),
		view({ group: "play-type-details", q: "physical" })
	];
	for (const each of views) assert.deepEqual(parse(libraryQuery(each).slice(1)), each);
	assert.equal(libraryQuery(DEFAULT_VIEW), "");
	assert.equal(libraryQuery(view({ q: "   " })), "", "a blank search is not kept");
	assert.equal(libraryQuery(view({ level: "project", q: "age 1" })), "?level=project&q=age+1");
});

test("a source address keeps the variable alongside encoded filters until cleared", () => {
	const id = "ce4e4a68-34eb-4091-a9f4-40834bad66b0";
	const filtered = view({ level: "project", q: "grass & sand" });
	assert.equal(libraryQuery(DEFAULT_VIEW, id), `?variable=${id}`);
	assert.equal(libraryQuery(filtered, id), `?variable=${id}&level=project&q=grass+%26+sand`);
	assert.equal(libraryQuery(filtered, null), "?level=project&q=grass+%26+sand");
});

test("hasFilters is false only for the whole list", () => {
	assert.equal(hasFilters(DEFAULT_VIEW), false);
	assert.equal(hasFilters(view({ q: "  " })), false);
	assert.equal(hasFilters(view({ q: "a" })), true);
	assert.equal(hasFilters(view({ format: "text" })), true);
	assert.equal(hasFilters(view({ level: "universal" })), true);
});

test("group slugs are readable and stable", () => {
	assert.equal(groupSlug("Target Child Details"), "target-child-details");
	assert.equal(groupSlug("Activity Intensity & Movement Details"), "activity-intensity-movement-details");
	assert.equal(groupSlug("  Café Surfaces "), "cafe-surfaces");
	assert.equal(groupSlug("&&&"), "group");
	assert.deepEqual(
		GROUPS.map(group => group.name),
		["Café Surfaces", "Lab Ops", "Play Type Details", "Target Child Details"],
		"each group once, by name"
	);
});

test("names that give one slug stay separate groups, each with its own slug, in any order", () => {
	const named = (n, group) =>
		entry(
			uuid(400 + n),
			"project",
			`Near${n}`,
			{ label: `Near ${n}`, exportColumn: `Near_${n}`, kind: "text" },
			{ group }
		);
	const entries = [named(1, "Play-Details"), named(2, "play details"), named(3, "Play Details")];
	const groups = libraryGroups(entries);
	assert.deepEqual(groups, [
		{ slug: "play-details", name: "Play Details" },
		{ slug: "play-details-2", name: "play details" },
		{ slug: "play-details-3", name: "Play-Details" }
	]);
	assert.deepEqual(libraryGroups([...entries].reverse()), groups, "the same slugs whatever the order");
	for (const group of groups) {
		const shown = filterEntries(entries, view({ group: group.slug }), groups);
		assert.deepEqual(
			shown.map(({ variable }) => variable.group),
			[group.name],
			`${group.slug} keeps ${group.name} only`
		);
		assert.deepEqual(filterEntries(entries, view({ group: group.slug })), shown, "the same without groups given");
	}
	const context = { scope: "project", sites: [], groups };
	assert.equal(parseLibraryView(new URLSearchParams("group=play-details-3"), context).group, "play-details-3");
	assert.equal(parseLibraryView(new URLSearchParams("group=play-details-4"), context).group, null);
});

test("level chips count every level, sites by name, a site with no variables included", () => {
	assert.deepEqual(
		levelChips(ENTRIES, SITES, "project").map(chip => [chip.value, chip.label, chip.count]),
		[
			["all", "All", 9],
			["universal", "Universal", 4],
			["organization", "Organization", 1],
			["project", "Project", 3],
			[`site-${EMPTY_SITE.id}`, "Empty site", 0],
			[`site-${FALL_CREEK.id}`, "Fall Creek", 1]
		]
	);
	const orgEntries = [UNIVERSAL_AGE1, ORG_NOTE];
	assert.deepEqual(
		levelChips(orgEntries, [], "organization").map(chip => [chip.value, chip.count]),
		[
			["all", 2],
			["universal", 1],
			["organization", 1]
		],
		"the organization page has no Project or site chips"
	);
	assert.equal(levelCount(ENTRIES, `site-${EMPTY_SITE.id}`), 0);
});

test("rows are Universal first, then Organization, Project and sites, by code with numbers in order", () => {
	assert.deepEqual(codes(sortedEntries(ENTRIES, SITES)), [
		"universal:Age1",
		"universal:Age2",
		"universal:Age10",
		"universal:PlayType1",
		"organization:LabNote",
		"project:Age1",
		"project:PlayDetail1",
		"project:PlaySub1",
		"site:Surface1"
	]);
	assert.deepEqual(
		sortedSites(SITES).map(site => site.name),
		["Empty site", "Fall Creek"]
	);
});

test("two variables with one code stay two rows, told apart by level and id", () => {
	const found = filterEntries(sortedEntries(ENTRIES, SITES), view({ q: "age1" })).filter(
		({ variable }) => variable.code === "Age1"
	);
	assert.deepEqual(codes(found), ["universal:Age1", "project:Age1"]);
	assert.notEqual(found[0].variable.id, found[1].variable.id);
	assert.deepEqual(
		found.map(({ variable }) => levelLabel(variable, SITES)),
		["Universal", "Project"]
	);
});

test("each filter narrows the list", () => {
	const all = sortedEntries(ENTRIES, SITES);
	assert.deepEqual(codes(filterEntries(all, view({ level: "organization" }))), ["organization:LabNote"]);
	assert.deepEqual(codes(filterEntries(all, view({ level: `site-${FALL_CREEK.id}` }))), ["site:Surface1"]);
	assert.deepEqual(filterEntries(all, view({ level: `site-${EMPTY_SITE.id}` })), []);
	assert.deepEqual(codes(filterEntries(all, view({ group: "lab-ops" }))), ["organization:LabNote"]);
	assert.deepEqual(codes(filterEntries(all, view({ format: "number" }))), ["universal:Age10"]);
	assert.deepEqual(codes(filterEntries(all, view({ level: "project", group: "play-type-details", format: "one" }))), [
		"project:PlaySub1"
	]);
});

test("the search reads the code, name, data column and option labels, every word, any case or accent", () => {
	const all = sortedEntries(ENTRIES, SITES);
	const search = q => codes(filterEntries(all, view({ q })));
	assert.deepEqual(search("PLAYTYPE1"), ["universal:PlayType1"], "code");
	assert.deepEqual(search("LAB NOTE"), ["organization:LabNote"], "name, both words, without case or accent");
	assert.deepEqual(search("child_agerange"), ["universal:Age1", "universal:Age2"], "data column");
	assert.deepEqual(search("3-5 yrs"), ["universal:Age1"], "option label");
	assert.deepEqual(search("climbing"), ["project:PlaySub1"], "an option a parent's answer chooses");
	assert.deepEqual(search("younger five"), ["project:Age1"], "words in any order");
	assert.deepEqual(search("grass surface"), ["site:Surface1"]);
	assert.deepEqual(search("age_0_2"), [], "option codes are not searched");
	assert.deepEqual(search("cafe"), [], "groups are filtered by the group select, not the search");
	assert.deepEqual(search("  "), codes(all));
});

test("an empty level says what is missing, who can add to it, and offers to create one only to them", () => {
	const site = `site-${EMPTY_SITE.id}`;
	assert.equal(emptyLevelText(site, "project").title, "No variables belong to this site");
	assert.equal(emptyLevelText("project", "project").title, "This project has no variables of its own");
	assert.equal(emptyLevelText("organization", "organization").title, "This organization has no variables of its own");

	// A viewer is told who can add, and never offered what this page will not let them do.
	assert.equal(emptyLevelText("project", "project").body, "Project managers can add them.");
	assert.equal(emptyLevelText(site, "project").body, "Project managers can add them.");
	assert.equal(emptyLevelText("organization", "project").body, "Organization owners and admins can add them.");
	assert.equal(emptyLevelText("all", "project").body, "This project can use no variables yet.");
	assert.equal(emptyLevelText("all", "organization").body, "This organization can use no variables yet.");

	// Someone the page offers "New variable" is pointed at it.
	assert.equal(emptyLevelText("project", "project", true).body, "Save one from a form question, or create one here.");
	assert.equal(emptyLevelText(site, "project", true).body, "Create one here.");
	assert.equal(
		emptyLevelText("organization", "organization", true).body,
		"Organization owners and admins can add them. Create one here."
	);
	// A project's page adds Organization variables through New variable, not from the empty level.
	assert.equal(emptyLevelText("organization", "project", true).body, "Organization owners and admins can add them.");
	assert.equal(
		emptyLevelText("all", "project", true).body,
		"This project can use no variables yet. Save one from a form question, or create one here."
	);
	for (const level of ["project", "organization", site, "all", "universal"])
		for (const canAdd of [false, true])
			assert.doesNotMatch(emptyLevelText(level, "project", canAdd).body, /not available yet/);
});

test("a display rule reads in words and names the variables it needs by code", () => {
	const byId = new Map(ENTRIES.map(({ variable }) => [variable.id, variable]));
	assert.equal(
		ruleText(DEPENDENT.variable.settings.dependsOn, byId),
		"Shown when PlayType1 (Primary Play Type 1) is “Physical” and a variable this library does not list has an answer"
	);
	assert.equal(
		ruleText(
			{
				kind: "any",
				of: [
					{ kind: "notEquals", question: PLAY_TYPE.variable.id, option: "imaginative" },
					{
						kind: "all",
						of: [
							{ kind: "includes", question: SITE_SURFACE.variable.id, option: "grass" },
							{ kind: "answered", question: ORG_NOTE.variable.id }
						]
					}
				]
			},
			byId
		),
		"Shown when PlayType1 (Primary Play Type 1) is not “Imaginative” or (Surface1 (Surface under the play event) includes “Grass” and LabNote (Lab nóte) has an answer)"
	);
});

test("a variable's facts start with its data column and end with its source", () => {
	const byId = new Map(ENTRIES.map(({ variable }) => [variable.id, variable]));
	const facts = variableFacts(UNIVERSAL_AGE1.variable, byId);
	assert.deepEqual(facts[0], { label: "Data column", value: "Child_AgeRange", mono: true });
	assert.deepEqual(facts.at(-1), { label: "Source", value: "Workbook · B1", mono: false });
	assert.deepEqual(
		variableFacts(DYNAMIC.variable, byId).find(fact => fact.label === "Options follow"),
		{ label: "Options follow", value: "The answer to PlayType1 (Primary Play Type 1)", mono: false }
	);
	assert.ok(variableFacts(DEPENDENT.variable, byId).some(fact => fact.label === "Display rule"));
	assert.deepEqual(
		variableFacts(ORG_NOTE.variable, byId).find(fact => fact.label === "Longest answer"),
		{ label: "Longest answer", value: "200 characters", mono: false }
	);
	assert.deepEqual(
		optionGroups(DYNAMIC.variable.settings).map(group => [group.title, group.options.map(option => option.code)]),
		[["When the earlier answer is “Physical”", ["climbing"]]]
	);
	assert.deepEqual(optionGroups(ORG_NOTE.variable.settings), []);
});

test("the read is checked: nulls for absent settings pass, a malformed variable fails the whole read", () => {
	const response = {
		context: { organization_id: ORG, project_id: PROJECT },
		sites: SITES,
		variables: [
			{
				...UNIVERSAL_AGE1,
				variable: {
					...UNIVERSAL_AGE1.variable,
					etag: '"x"',
					created_at: "2026-11-14T00:00:00Z",
					archived_by: "someone",
					settings: { ...UNIVERSAL_AGE1.variable.settings, hint: null, dependsOn: null }
				}
			},
			DEPENDENT,
			DYNAMIC
		]
	};
	const parsed = librarySchema.safeParse(response);
	assert.ok(parsed.success, parsed.error?.message);
	assert.equal(parsed.data.variables[0].variable.settings.hint, null);
	assert.equal("archived_by" in parsed.data.variables[0].variable, false, "keys the web does not use are dropped");
	// The list's revision and creation time are kept: a variable page and a lost create's inspection read them.
	assert.equal(parsed.data.variables[0].variable.etag, '"x"');
	assert.equal(parsed.data.variables[0].variable.created_at, "2026-11-14T00:00:00Z");
	const bare = structuredClone(response);
	delete bare.variables[0].variable.etag;
	delete bare.variables[0].variable.created_at;
	assert.ok(librarySchema.safeParse(bare).success, "a row written before them still parses");

	const noLabel = structuredClone(response);
	delete noLabel.variables[0].variable.settings.label;
	assert.equal(librarySchema.safeParse(noLabel).success, false);
	const badId = structuredClone(response);
	badId.variables[0].variable.id = "Age1";
	assert.equal(librarySchema.safeParse(badId).success, false, "identity is a UUID, never a code");
	const badLevel = structuredClone(response);
	badLevel.variables[0].variable.level = "global";
	assert.equal(librarySchema.safeParse(badLevel).success, false);
});
