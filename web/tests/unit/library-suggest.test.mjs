import assert from "node:assert/strict";
import test from "node:test";

import { uuid } from "./fixtures.mjs";
import { AGE1, AGE2, entry, PLAY_TYPE, SHADE, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

const { queryWords, readRecent, RECENT_MAX, rememberPicks, slips, SUGGEST_MAX, suggests, suggestVariables, withPicks } =
	await load("features/library/suggest.ts");

/** The weather question WEB-72 names: "wether" must find it. */
const WEATHER = variable(
	uuid(150),
	"Climate1",
	{
		label: "What is the weather right now?",
		exportColumn: "Weather",
		kind: "many",
		options: [
			{ code: "full_sun", label: "Full sun" },
			{ code: "light_rain", label: "Light rain" }
		]
	},
	{ group: "Climate Conditions", section: "Climate" }
);
const CAFE = variable(uuid(151), "Cafe1", {
	label: "Is the café open?",
	exportColumn: "Cafe_Open",
	kind: "one",
	options: []
});
const ENTRIES = [AGE1, AGE2, PLAY_TYPE, SHADE, WEATHER, CAFE].map(item => entry(item));

const codes = (text, recent, entries = ENTRIES) =>
	suggestVariables(entries, text, recent).map(suggestion => suggestion.entry.variable.code);

test("a misspelt word finds the variable: wether suggests Climate1", () => {
	assert.deepEqual(codes("wether"), ["Climate1"]);
	assert.deepEqual(codes("Wheather"), ["Climate1"]);
});

test("a half-typed word finds the variable it is on its way to", () => {
	assert.deepEqual(codes("wethe"), ["Climate1"]);
	assert.deepEqual(codes("clim"), ["Climate3", "Climate1"]);
	// Once a space follows, the word is finished and must match as a whole word, a start or a near spelling.
	assert.deepEqual(codes("wethe "), []);
});

test("a question typed in full finds the variable it shares its key words with", () => {
	assert.deepEqual(codes("What is the wether like today?"), ["Climate1"]);
	assert.deepEqual(codes("What is the child's age range"), ["Age1", "Age2"]);
});

test("the code, its name without the number, the data column and option labels are searched", () => {
	assert.deepEqual(codes("PlayType1"), ["PlayType1"]);
	assert.deepEqual(codes("climate"), ["Climate3", "Climate1"]);
	assert.deepEqual(codes("Child_AgeRange"), ["Age1", "Age2"]);
	assert.deepEqual(codes("rain"), ["Climate1"]);
	assert.deepEqual(codes("imaginative"), ["PlayType1"]);
});

test("case and accents are ignored", () => {
	assert.deepEqual(codes("CAFE"), ["Cafe1"]);
	assert.deepEqual(codes("café"), ["Cafe1"]);
});

test("nothing is suggested for fewer than three letters or only the little words", () => {
	assert.equal(suggests("ag"), false);
	assert.deepEqual(codes("ag"), []);
	assert.equal(suggests("what is the"), false);
	assert.deepEqual(codes("what is the"), []);
	assert.deepEqual(codes("   "), []);
	assert.deepEqual(queryWords("What is THE weather, the weather?"), ["weather"]);
});

test("short words must be spelt right: three letters allow no slip", () => {
	assert.deepEqual(codes("sux"), []);
	assert.deepEqual(codes("sun"), ["Climate3", "Climate1"]);
});

test("a whole word ranks above the start of one, and that above a near spelling", () => {
	const shadeWord = variable(uuid(160), "Shady1", { label: "Shade", exportColumn: "S1", kind: "text" });
	const shadeStart = variable(uuid(161), "Shady2", { label: "Shaded seating", exportColumn: "S2", kind: "text" });
	const shadeNear = variable(uuid(162), "Shady3", { label: "Shame", exportColumn: "S3", kind: "text" });
	const entries = [shadeNear, shadeStart, shadeWord].map(item => entry(item));
	assert.deepEqual(codes("shade", [], entries), ["Shady1", "Shady2", "Shady3"]);
});

test("more words matched rank first, and a variable must match a third of them", () => {
	assert.deepEqual(codes("sun rain"), ["Climate1", "Climate3"]);
	// Four words need two: the zone's "sun" alone is not enough.
	assert.deepEqual(codes("child age range sun"), ["Age1", "Age2"]);
});

test("among equal matches, this person's recent picks come first, newest first", () => {
	assert.deepEqual(codes("age range"), ["Age1", "Age2"]);
	assert.deepEqual(codes("age range", [AGE2.id]), ["Age2", "Age1"]);
	assert.deepEqual(codes("age range", [AGE1.id, AGE2.id]), ["Age1", "Age2"]);
	// A recent pick never outranks a better match.
	assert.deepEqual(codes("sun rain", [SHADE.id]), ["Climate1", "Climate3"]);
});

test("at most five suggestions", () => {
	const many = Array.from({ length: 12 }, (_, index) =>
		entry(
			variable(uuid(400 + index), `Swing${index + 1}`, {
				label: `Swing ${index + 1}`,
				exportColumn: `Swing_${index + 1}`,
				kind: "text"
			})
		)
	);
	const found = codes("swing", [], many);
	assert.equal(found.length, SUGGEST_MAX);
	assert.deepEqual(found, ["Swing1", "Swing2", "Swing3", "Swing4", "Swing5"]);
});

test("slips counts a swap of neighbours as one and gives up past the limit", () => {
	assert.equal(slips("wether", "weather", 1), 1);
	assert.equal(slips("wetaher", "weather", 1), 1);
	assert.equal(slips("climb", "climb", 1), 0);
	assert.equal(slips("swing", "slide", 1), 2);
	assert.equal(slips("a", "abcdef", 2), 3);
});

test("a search over 600 variables is quick enough to run as the person types", () => {
	const words = ["swing", "slide", "climbing", "frame", "sandpit", "bench", "shade", "water", "loose", "parts"];
	const big = Array.from({ length: 600 }, (_, index) =>
		entry(
			variable(uuid(1000 + index), `Var${index}`, {
				label: `How many children use the ${words[index % 10]} near ${words[(index * 7) % 10]} ${index}`,
				exportColumn: `Column_${index}`,
				kind: "one",
				options: words.slice(0, 6).map(word => ({ code: `${word}_${index}`, label: `${word} ${index}` }))
			})
		)
	);
	suggestVariables(big, "warm up");
	const runs = 20;
	const started = performance.now();
	for (let run = 0; run < runs; run += 1)
		suggestVariables(big, "How many childern are on the climbng frame near the sandpt");
	const each = (performance.now() - started) / runs;
	// A frame is 16 ms; the search is also deferred behind the typing, so this is a ceiling, not a target.
	assert.ok(each < 16, `one search took ${each.toFixed(1)} ms`);
});

test("recent picks put the newest first, each once, and keep twenty", () => {
	assert.deepEqual(withPicks(["a", "b", "c"], ["c", "d"]), ["c", "d", "a", "b"]);
	const long = Array.from({ length: 30 }, (_, index) => `v${index}`);
	assert.equal(withPicks(long, ["new"]).length, RECENT_MAX);
	assert.equal(withPicks(long, ["new"])[0], "new");
});

test("recent picks are kept per organization and project in this browser, and an unusable store is never an error", () => {
	const stored = new Map();
	globalThis.window = {
		localStorage: {
			getItem: key => stored.get(key) ?? null,
			setItem: (key, value) => stored.set(key, value)
		}
	};
	try {
		assert.deepEqual(readRecent("org-a/p1"), []);
		rememberPicks("org-a/p1", [AGE1.id]);
		rememberPicks("org-a/p1", [WEATHER.id]);
		assert.deepEqual(readRecent("org-a/p1"), [WEATHER.id, AGE1.id]);
		assert.deepEqual(readRecent("org-b/p1"), []);
		stored.set("activity-mapper:library-recent:org-a/p1", "not a list");
		assert.deepEqual(readRecent("org-a/p1"), []);
		stored.set("activity-mapper:library-recent:org-a/p1", JSON.stringify([AGE1.id, 7, null]));
		assert.deepEqual(readRecent("org-a/p1"), [AGE1.id]);
		globalThis.window = {
			localStorage: {
				getItem: () => {
					throw new Error("blocked");
				},
				setItem: () => {
					throw new Error("full");
				}
			}
		};
		assert.deepEqual(readRecent("org-a/p1"), []);
		assert.doesNotThrow(() => rememberPicks("org-a/p1", [AGE1.id]));
	} finally {
		delete globalThis.window;
	}
});
