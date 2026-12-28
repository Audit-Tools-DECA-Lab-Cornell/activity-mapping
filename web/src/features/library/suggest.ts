import type { LibraryEntry, LibraryVariable } from "./schema";

/**
 * Type-ahead suggestions in "Add a question" (WEB-72, LIBRARY-UI.md section 9), pure so the unit tests load
 * them directly. The search runs over the library the editor already read: the contract has no search on the
 * server, and the largest project library is about 570 variables. It forgives a slip of the keyboard
 * ("wether" finds "weather"), ignores case and accents, and skips the little words every question has, so a
 * full question as observers read it still finds the variable that asks it.
 */

/** Fewer letters than this show no suggestions: two letters match half the library. */
export const SUGGEST_MIN = 3;
/** At most this many suggestions under the field. */
export const SUGGEST_MAX = 5;
/** Only the first words typed are searched; a pasted paragraph is not a question. */
const QUERY_MAX = 200;

/** Words that every question has, which say nothing about which variable it is. */
const STOP_WORDS = new Set([
	"a",
	"an",
	"and",
	"any",
	"are",
	"at",
	"be",
	"by",
	"did",
	"do",
	"does",
	"for",
	"from",
	"has",
	"have",
	"how",
	"if",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"the",
	"there",
	"this",
	"to",
	"was",
	"what",
	"which",
	"who",
	"with"
]);

/** Folds case and accents, so "cafe" finds "Café", as the Library page's search does. */
function fold(text: string): string {
	return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

function wordsOf(text: string): string[] {
	return fold(text)
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

/** The words a query is searched by: no little words, each once, at most the first 200 characters. */
export function queryWords(text: string): string[] {
	return [...new Set(wordsOf(text.slice(0, QUERY_MAX)).filter(word => !STOP_WORDS.has(word)))];
}

/** Whether there is enough typed to suggest anything. */
export function suggests(text: string): boolean {
	return text.trim().length >= SUGGEST_MIN && queryWords(text).length > 0;
}

const indexes = new WeakMap<LibraryVariable, readonly string[]>();

/**
 * The words a variable is found by: its code (also without its number, so "climate" finds Climate1), its
 * wording, its data column and every option label.
 */
function indexOf(variable: LibraryVariable): readonly string[] {
	const known = indexes.get(variable);
	if (known) return known;
	const { settings } = variable;
	const options = [
		...(settings.options ?? []),
		...Object.values(settings.dynamicFrom?.sets ?? {}).flatMap(set => set.options)
	].map(option => option.label);
	const code = fold(variable.code);
	const words = new Set([
		code,
		code.replace(/\d+$/, ""),
		...wordsOf([settings.label, settings.exportColumn, ...options].join("\n"))
	]);
	words.delete("");
	const index = [...words];
	indexes.set(variable, index);
	return index;
}

/**
 * Edit distance with a swap of two neighbours counted as one slip, given up as soon as it must pass `limit`,
 * so a word far from the typed one costs a few comparisons.
 */
export function slips(a: string, b: string, limit: number): number {
	if (Math.abs(a.length - b.length) > limit) return limit + 1;
	let before: number[] = [];
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i += 1) {
		const current = [i];
		let best = i;
		for (let j = 1; j <= b.length; j += 1) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
				value = Math.min(value, before[j - 2] + 1);
			current.push(value);
			best = Math.min(best, value);
		}
		if (best > limit) return limit + 1;
		before = previous;
		previous = current;
	}
	return previous[b.length];
}

/** How many slips a typed word may have: none under four letters, one up to seven, then two. */
function allowedSlips(word: string): number {
	if (word.length < 4) return 0;
	return word.length < 8 ? 1 : 2;
}

/** How one typed word matches one indexed word: 3 the whole word, 2 its start, 1 a near spelling, 0 not at all. */
function tokenScore(word: string, candidate: string, typing: boolean): number {
	if (candidate === word) return 3;
	if (word.length >= 2 && candidate.startsWith(word)) return 2;
	const limit = allowedSlips(word);
	if (limit === 0) return 0;
	if (slips(word, candidate, limit) <= limit) return 1;
	// The last word may be half typed: "wethe" is on its way to "weather".
	if (typing && candidate.length > word.length && slips(word, candidate.slice(0, word.length + 1), limit) <= limit)
		return 1;
	return 0;
}

/**
 * How well one typed word matches a variable: its best match among the variable's words. Libraries repeat
 * their words, so each comparison is kept for the rest of the search in `seen`.
 */
function wordScore(word: string, index: readonly string[], typing: boolean, seen: Map<string, number>): number {
	let best = 0;
	for (const candidate of index) {
		let value = seen.get(candidate);
		if (value === undefined) {
			value = tokenScore(word, candidate, typing);
			seen.set(candidate, value);
		}
		if (value > best) best = value;
		if (best === 3) break;
	}
	return best;
}

export type Suggestion = {
	readonly entry: LibraryEntry;
	/** How many of the typed words it matches. */
	readonly matched: number;
	/** The sum of those words' scores. */
	readonly score: number;
};

/**
 * The variables the typed words suggest, best first: more words matched, then better matches, then the ones
 * this person picked most recently (`recent`, newest first), then the library's own order. A variable must
 * match at least a third of the words, so a question typed in full still finds the variable it shares its key
 * words with.
 */
export function suggestVariables(
	entries: readonly LibraryEntry[],
	text: string,
	recent: readonly string[] = [],
	max = SUGGEST_MAX
): Suggestion[] {
	if (!suggests(text)) return [];
	const words = queryWords(text);
	// The last word is still being typed unless a space or a mark follows it.
	const typing = /[\p{L}\p{N}]$/u.test(text.slice(0, QUERY_MAX));
	const needed = Math.max(1, Math.ceil(words.length / 3));
	const seen = words.map(() => new Map<string, number>());
	const order = new Map(recent.map((id, index) => [id, index]));
	const found: (Suggestion & { readonly at: number })[] = [];
	entries.forEach((entry, at) => {
		const index = indexOf(entry.variable);
		let matched = 0;
		let score = 0;
		words.forEach((word, position) => {
			const value = wordScore(word, index, typing && position === words.length - 1, seen[position]);
			if (value > 0) {
				matched += 1;
				score += value;
			}
		});
		if (matched >= needed) found.push({ entry, matched, score, at });
	});
	const recency = (entry: LibraryEntry) => order.get(entry.variable.id) ?? Number.POSITIVE_INFINITY;
	found.sort(
		(a, b) => b.matched - a.matched || b.score - a.score || recency(a.entry) - recency(b.entry) || a.at - b.at
	);
	return found.slice(0, max).map(({ entry, matched, score }) => ({ entry, matched, score }));
}

/** How many recent picks are kept for a project. */
export const RECENT_MAX = 20;

/** The recent picks with these just picked at the front, each once, at most `RECENT_MAX`. */
export function withPicks(recent: readonly string[], picked: readonly string[]): string[] {
	const fresh = [...new Set(picked)];
	return [...fresh, ...recent.filter(id => !fresh.includes(id))].slice(0, RECENT_MAX);
}

/** `scope` is the organization and project ("org/project"): a project's web address is unique only within its organization. */
function recentKey(scope: string): string {
	return `activity-mapper:library-recent:${scope}`;
}

/**
 * The variables picked from this project's library in this browser, newest first. Nothing on the server
 * records picks, so they stay in this browser; an unreadable store gives none and is never an error.
 */
export function readRecent(scope: string): string[] {
	try {
		const stored = JSON.parse(window.localStorage.getItem(recentKey(scope)) ?? "[]");
		return Array.isArray(stored)
			? stored.filter((id): id is string => typeof id === "string").slice(0, RECENT_MAX)
			: [];
	} catch {
		return [];
	}
}

/** Remembers variables picked from this project's library, from the panel or a suggestion. */
export function rememberPicks(scope: string, picked: readonly string[]): void {
	if (picked.length === 0) return;
	try {
		window.localStorage.setItem(recentKey(scope), JSON.stringify(withPicks(readRecent(scope), picked)));
	} catch {
		// A full or blocked store only costs the ranking; the pick itself already happened.
	}
}
