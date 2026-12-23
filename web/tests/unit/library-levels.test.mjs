import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import { AGE1, entry, PLAY_TYPE, PROJECT_AGE1, SITE, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

const {
	destinationsFor,
	destinationValue,
	eligibleParents,
	parentAllowed,
	parseDestination,
	pseudoQuestions,
	requiredVariables
} = await load("features/library/levels.ts");

const OTHER_SITE = { id: uuid(701), code: "empty-site", name: "Empty test site" };
/** A UUID with letters in it, so a test that changes its case changes something. */
const lettered = n => uuid(n).replace("00000000", "abcdef00");
const LETTER_SITE = { id: lettered(702), code: "lettered-site", name: "Lettered site" };
const SITES = [SITE, OTHER_SITE];

const choice = (label, column) => ({
	label,
	exportColumn: column,
	kind: "one",
	options: [
		{ code: "yes", label: "Yes" },
		{ code: "no", label: "No" }
	]
});
const ORG_SHADE = variable(uuid(201), "Shade1", choice("Shade", "Shade"), { level: "organization" });
const BENCH = variable(uuid(401), "Bench1", choice("Benches", "Benches"), { level: "site", site: SITE.id });
const OTHER_BENCH = variable(uuid(402), "Bench2", choice("Other benches", "Other_Benches"), {
	level: "site",
	site: OTHER_SITE.id
});

const ORGANIZATION = { level: "organization" };
const PROJECT = { level: "project" };
const AT_SITE = { level: "site", siteId: SITE.id };
const AT_OTHER_SITE = { level: "site", siteId: OTHER_SITE.id };

test("a parent suits a library on its own level or a lower one, and a site's parent only that site", () => {
	const allowed = (destination, parent) => parentAllowed(destination, parent);
	// Destinations across: Organization, Project, Fall Creek, Empty test site.
	const matrix = [
		[AGE1, [true, true, true, true]],
		[ORG_SHADE, [true, true, true, true]],
		[PROJECT_AGE1, [false, true, true, true]],
		[BENCH, [false, false, true, false]],
		[OTHER_BENCH, [false, false, false, true]]
	];
	for (const [parent, row] of matrix)
		assert.deepEqual(
			[ORGANIZATION, PROJECT, AT_SITE, AT_OTHER_SITE].map(destination => allowed(destination, parent)),
			row,
			parent.code
		);
	// Site identities compare as UUIDs, whatever their case.
	const letteredBench = { ...BENCH, site_id: LETTER_SITE.id };
	assert.equal(parentAllowed({ level: "site", siteId: LETTER_SITE.id.toUpperCase() }, letteredBench), true);
	assert.equal(
		parentAllowed({ level: "site", siteId: LETTER_SITE.id }, { ...BENCH, site_id: LETTER_SITE.id.toUpperCase() }),
		true
	);
	// A Site variable that names no site suits no site.
	assert.equal(parentAllowed(AT_SITE, { ...BENCH, site_id: null }), false);
});

test("a display rule offers only the levels that suit it, highest first and then by code", () => {
	const age10 = variable(uuid(302), "Age10", choice("Age, ten bands", "Age_10"), { level: "project" });
	const age2 = variable(uuid(303), "Age2", choice("Age, two bands", "Age_2"), { level: "project" });
	const entries = [OTHER_BENCH, BENCH, age10, PROJECT_AGE1, ORG_SHADE, age2, PLAY_TYPE, AGE1].map(item =>
		entry(item)
	);
	const codes = destination => eligibleParents(destination, entries).map(item => `${item.level}:${item.code}`);

	assert.deepEqual(codes(AT_SITE), [
		"universal:Age1",
		"universal:PlayType1",
		"organization:Shade1",
		"project:Age1",
		"project:Age2",
		"project:Age10",
		"site:Bench1"
	]);
	// A Project variable lists no Site variables, and an Organization one neither.
	assert.deepEqual(codes(PROJECT), [
		"universal:Age1",
		"universal:PlayType1",
		"organization:Shade1",
		"project:Age1",
		"project:Age2",
		"project:Age10"
	]);
	assert.deepEqual(codes(ORGANIZATION), ["universal:Age1", "universal:PlayType1", "organization:Shade1"]);
	assert.equal(codes(AT_OTHER_SITE).at(-1), "site:Bench2");
});

test("a variable's rule never offers itself or a variable that already depends on it, directly or not", () => {
	const self = variable(lettered(310), "Play1", choice("Play", "Play"), { level: "project" });
	// Climb1's rule needs Play1 deep inside an "any"; Sub1's answers follow Climb1; Free1 needs neither.
	const climb = variable(
		uuid(311),
		"Climb1",
		{
			...choice("Climbing", "Climb"),
			dependsOn: {
				kind: "all",
				of: [
					{ kind: "answered", question: AGE1.id },
					{ kind: "any", of: [{ kind: "equals", question: self.id, option: "yes" }] }
				]
			}
		},
		{ level: "project" }
	);
	const sub = variable(
		uuid(410),
		"Sub1",
		{
			label: "Climbing kind",
			exportColumn: "Climb_Kind",
			kind: "one",
			dynamicFrom: {
				question: climb.id,
				sets: {
					yes: {
						code: "kinds",
						exportColumn: "Climb_Kind",
						label: "Yes",
						options: [{ code: "rope", label: "Rope" }]
					}
				}
			}
		},
		{ level: "site", site: SITE.id }
	);
	const free = variable(uuid(312), "Free1", choice("Free play", "Free"), { level: "project" });
	const entries = [self, climb, sub, free, AGE1, BENCH].map(item => entry(item));

	const offered = eligibleParents(AT_SITE, entries, self.id.toUpperCase()).map(item => item.code);
	assert.deepEqual(offered, ["Age1", "Free1", "Bench1"]);
	// A new variable has no dependents yet, so everything that suits the level is offered.
	assert.deepEqual(
		eligibleParents(AT_SITE, entries).map(item => item.code),
		["Age1", "Climb1", "Free1", "Play1", "Bench1", "Sub1"]
	);
});

/** A yes/no variable whose answers follow `parent`. */
const following = (id, code, parent, more) =>
	variable(
		id,
		code,
		{
			label: code,
			exportColumn: code,
			kind: "one",
			dynamicFrom: {
				question: parent,
				sets: {
					yes: { code: `${code}_yes`, exportColumn: code, label: "Yes", options: [{ code: "a", label: "A" }] }
				}
			}
		},
		more
	);
/** A yes/no variable shown when `parent` has an answer. */
const shownAfter = (id, code, parent, more) =>
	variable(id, code, { ...choice(code, code), dependsOn: { kind: "answered", question: parent } }, more);

test("answers that follow the variable, and what depends on those, are never offered to its rule", () => {
	const self = variable(lettered(320), "Play1", choice("Play", "Play"), { level: "project" });
	// Kind1's answers follow Play1 directly; Note1's rule needs Kind1; Loose1 needs nothing.
	const kind = following(uuid(321), "Kind1", self.id, { level: "project" });
	const note = shownAfter(uuid(322), "Note1", kind.id, { level: "project" });
	const loose = variable(uuid(323), "Loose1", choice("Loose", "Loose"), { level: "project" });
	const entries = [self, kind, note, loose].map(item => entry(item));
	assert.deepEqual(
		eligibleParents(PROJECT, entries, self.id).map(item => item.code),
		["Loose1"]
	);
	// A rule that spells a UUID in capitals still names the same variable.
	const shouting = shownAfter(uuid(324), "Loud1", self.id.toUpperCase(), { level: "project" });
	assert.deepEqual(
		eligibleParents(PROJECT, [...entries, entry(shouting)], self.id).map(item => item.code),
		["Loose1"]
	);
});

test("a loop already in the read ends, and leaves out every variable on it", () => {
	const self = variable(uuid(330), "Loop1", choice("Loop one", "Loop_1"), { level: "project" });
	const back = shownAfter(uuid(331), "Loop2", self.id, { level: "project" });
	const looped = { ...self, settings: { ...self.settings, dependsOn: { kind: "answered", question: back.id } } };
	const free = variable(uuid(332), "Free1", choice("Free", "Free"), { level: "project" });
	const entries = [looped, back, free].map(item => entry(item));
	assert.deepEqual(
		eligibleParents(PROJECT, entries, looped.id).map(item => item.code),
		["Free1"]
	);
	assert.deepEqual(
		eligibleParents(PROJECT, entries, back.id).map(item => item.code),
		["Free1"]
	);
});

test("a variable not yet in the read leaves out only itself, and other sites stay out", () => {
	const entries = [AGE1, BENCH, OTHER_BENCH, PROJECT_AGE1].map(item => entry(item));
	assert.deepEqual(
		eligibleParents(AT_SITE, entries, uuid(398)).map(item => item.id),
		[AGE1.id, PROJECT_AGE1.id, BENCH.id]
	);
	// Editing Bench1 leaves out Bench1; Bench2 is another site's, whoever asks.
	assert.deepEqual(
		eligibleParents(AT_SITE, entries, BENCH.id).map(item => item.id),
		[AGE1.id, PROJECT_AGE1.id]
	);
});

test("a rule requires the variables it names and everything they need, each once, through rules and answer lists", () => {
	const zone = variable(uuid(340), "Zone1", choice("Zone", "zone"), { level: "project" });
	const shelter = shownAfter(lettered(341), "Shelter1", zone.id, { level: "project" });
	const kind = following(uuid(342), "Kind1", shelter.id.toUpperCase(), { level: "project" });
	// Shade1 also needs Zone1: two paths to one ancestor still count it once.
	const shade = shownAfter(lettered(343), "Shade1", zone.id, { level: "project" });
	const entries = [zone, shelter, kind, shade, AGE1].map(item => entry(item));
	assert.deepEqual(
		requiredVariables([kind.id, shade.id.toUpperCase()], entries).map(item => item.code),
		["Kind1", "Shade1", "Shelter1", "Zone1"]
	);
	assert.deepEqual(requiredVariables([], entries), []);
	// A name the read does not list is skipped, and so is anything only it would need.
	assert.deepEqual(
		requiredVariables([uuid(399), AGE1.id], entries).map(item => item.code),
		["Age1"]
	);
	// A loop in the read ends.
	const loop = { ...zone, settings: { ...zone.settings, dependsOn: { kind: "answered", question: shelter.id } } };
	assert.deepEqual(
		requiredVariables(
			[shelter.id],
			[loop, shelter].map(item => entry(item))
		).map(item => item.code),
		["Shelter1", "Zone1"]
	);
});

test("the level question lists Project, each site by name, and Organization only for owners and admins", () => {
	const project = destinationsFor({ scope: "project", sites: SITES, canManageOrganization: false });
	assert.deepEqual(project, [
		{
			value: "project",
			label: "Project",
			description: "Only this project's forms can use it.",
			destination: { level: "project" }
		},
		{
			value: `site-${OTHER_SITE.id}`,
			label: "Site · Empty test site",
			description: "Only this site's forms can use it.",
			destination: { level: "site", siteId: OTHER_SITE.id }
		},
		{
			value: `site-${SITE.id}`,
			label: "Site · Fall Creek",
			description: "Only this site's forms can use it.",
			destination: { level: "site", siteId: SITE.id }
		}
	]);
	const owner = destinationsFor({ scope: "project", sites: SITES, canManageOrganization: true });
	assert.deepEqual(
		owner.map(option => option.label),
		["Project", "Site · Empty test site", "Site · Fall Creek", "Organization"]
	);
	assert.deepEqual(owner.at(-1), {
		value: "organization",
		label: "Organization",
		description: "Every project in this organization can use it.",
		destination: { level: "organization" }
	});
	// The organization page adds to its own library, so it has nothing to choose.
	assert.deepEqual(
		destinationsFor({ scope: "organization", sites: [], canManageOrganization: true }).map(option => option.value),
		["organization"]
	);
	for (const option of owner) assert.equal(destinationValue(option.destination), option.value);
	// A project with no sites offers its own level, and Organization only to owners and admins.
	assert.deepEqual(
		destinationsFor({ scope: "project", sites: [], canManageOrganization: false }).map(option => option.value),
		["project"]
	);
	assert.deepEqual(
		destinationsFor({ scope: "project", sites: [], canManageOrganization: true }).map(option => option.value),
		["project", "organization"]
	);
});

test("the address preselects a level only when it names one this person can add to", () => {
	const may = { organization: true };
	const mayNot = { organization: false };
	assert.deepEqual(parseDestination("project", SITES, mayNot), { level: "project" });
	assert.deepEqual(parseDestination("organization", SITES, may), { level: "organization" });
	assert.equal(parseDestination("organization", SITES, mayNot), null);
	assert.deepEqual(parseDestination(`site-${LETTER_SITE.id.toUpperCase()}`, [...SITES, LETTER_SITE], mayNot), {
		level: "site",
		siteId: LETTER_SITE.id
	});
	// However the site list spells it, the destination keeps the site's own identity.
	const loud = { ...LETTER_SITE, id: LETTER_SITE.id.toUpperCase() };
	assert.deepEqual(parseDestination(`site-${LETTER_SITE.id}`, [loud], mayNot), { level: "site", siteId: loud.id });
	assert.deepEqual(parseDestination([`site-${OTHER_SITE.id}`, "project"], SITES, mayNot), {
		level: "site",
		siteId: OTHER_SITE.id
	});
	for (const nothing of [
		undefined,
		null,
		"",
		[],
		"all",
		"universal",
		"site-",
		`site-${uuid(799)}`,
		`SITE-${SITE.id}`,
		`site-${SITE.id} `,
		` project`,
		"Project"
	])
		assert.equal(parseDestination(nothing, SITES, may), null, String(nothing));
	// The first value decides, as the Library page writes only one.
	assert.equal(parseDestination(["organization", "project"], SITES, mayNot), null);
	assert.equal(parseDestination(`site-${SITE.id}`, [], may), null);
	for (const destination of [PROJECT, ORGANIZATION, AT_SITE])
		assert.deepEqual(parseDestination(destinationValue(destination), SITES, may), destination);
});

test("variables become questions a rule can name by UUID, with their own wording and answers", () => {
	const [play, bench] = pseudoQuestions([PLAY_TYPE, BENCH]);
	assert.equal(play.id, PLAY_TYPE.id);
	assert.equal(play.label, "Primary Play Type 1");
	assert.equal(play.kind, "one");
	assert.deepEqual(
		play.options.map(option => option.code),
		["physical", "imaginative"]
	);
	assert.equal("librarySource" in play, false);
	assert.equal(bench.id, BENCH.id);
	assert.equal(bench.code, "Bench1");
});
