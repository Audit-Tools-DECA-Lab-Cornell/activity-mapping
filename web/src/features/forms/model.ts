import { boundFormVersions } from "@/lib/api/sites";
import type { FormSummary, Site, VersionState } from "@/lib/api/types";
import type { Condition, FormDefinition, Question } from "@/lib/forms";

import type { RawDefinition, RawQuestion } from "./raw";

/**
 * The Forms screens' reading of what the API holds: forms with their versions and the sites whose current
 * map package names each one, and the differences between a draft and the version before it. Plain
 * functions over plain data, so a server page can call them and a client screen can receive the result.
 */

/* ── Forms, versions and the sites that use them ──────────────────────────── */

/** A site, as the Forms screens name it. */
export type SiteRef = { readonly code: string; readonly name: string };

/** A site whose current map package names a version of a form, with the version it names. */
export type SiteUse = SiteRef & {
	/** The version number the map names: 1 for "v1". */
	readonly version: number;
	readonly versionCode: string;
};

export type VersionRow = {
	readonly code: string;
	readonly etag: string;
	readonly version: number;
	readonly state: VersionState;
	readonly title: string | null;
	readonly questionCount: number;
	/** ISO time, or null for a version that is not published. */
	readonly publishedAt: string | null;
	readonly createdAt: string;
	/** The sites whose current map package was prepared with this version. */
	readonly sites: readonly SiteRef[];
	/**
	 * True for a version from before the form editor, which holds a field list rather than questions. The
	 * API counts no questions in it; it can be read, but not copied or changed.
	 */
	readonly legacy: boolean;
};

export type FormRow = {
	readonly code: string;
	readonly name: string;
	readonly createdAt: string;
	/** Newest first. */
	readonly versions: readonly VersionRow[];
	/** The newest published version. */
	readonly published: VersionRow | null;
	/** Every draft, newest first. Only a manager is sent any. */
	readonly drafts: readonly VersionRow[];
	/** The newest version in any state: the one "Start new draft" copies. */
	readonly newest: VersionRow | null;
	/**
	 * Every site whose current package names any version of this form, with the version it names, newest
	 * version first. It can be older than `published`: a new version reaches a site only through a new map.
	 */
	readonly uses: readonly SiteUse[];
};

/** The sites whose current map package binds this form version, as its play form or its inventory form. */
export function sitesUsing(code: string, sites: readonly Site[]): SiteRef[] {
	return sites
		.filter(site => site.package !== null && boundFormVersions(site.package.forms).includes(code))
		.map(site => ({ code: site.code, name: site.name }));
}

export function formRows(forms: readonly FormSummary[], sites: readonly Site[]): FormRow[] {
	return forms.map(form => {
		const versions = [...form.versions]
			.sort((a, b) => b.version - a.version)
			.map(
				(version): VersionRow => ({
					code: version.code,
					etag: version.etag,
					version: version.version,
					state: version.state,
					title: version.title,
					questionCount: version.question_count,
					publishedAt: version.published_at,
					createdAt: version.created_at,
					sites: sitesUsing(version.code, sites),
					legacy: version.question_count === 0
				})
			);
		return {
			code: form.code,
			name: form.name,
			createdAt: form.created_at,
			versions,
			published: versions.find(version => version.state === "published") ?? null,
			drafts: versions.filter(version => version.state === "draft"),
			newest: versions[0] ?? null,
			uses: versions.flatMap(version =>
				version.sites.map((site): SiteUse => ({ ...site, version: version.version, versionCode: version.code }))
			)
		};
	});
}

/**
 * The version a draft or a published version is compared with: the nearest frozen (published or retired)
 * version before it in the same form. Null for the first version, and for one whose earlier version is
 * from before the form editor, which has no questions to compare.
 */
export function baseVersionOf(form: Pick<FormRow, "versions">, code: string): VersionRow | null {
	const at = form.versions.find(version => version.code === code);
	if (!at) return null;
	const base = form.versions.find(version => version.version < at.version && version.state !== "draft");
	return base && !base.legacy ? base : null;
}

/** The form a version code belongs to, by the version lists. */
export function formOfVersion<T extends Pick<FormRow, "versions">>(forms: readonly T[], code: string): T | undefined {
	return forms.find(form => form.versions.some(version => version.code === code));
}

/* ── What observers receive ───────────────────────────────────────────────── */

/** The Form sections that ask about a zone rather than a play event. */
export const ZONE_ACTS: ReadonlySet<string> = new Set(["Climate", "Inventory"]);
/** The section every form shares, whether it asks about a zone or about play. */
export const SHARED_ACTS: ReadonlySet<string> = new Set(["Record"]);

/**
 * Whether the form asks only about a zone (its climate, the loose parts available) and nothing about a
 * play event: a form a map package can bind as its inventory form. Every other form is a play form. Either
 * way a site uses a form only when its current map package names it (contract "Package forms").
 */
export function isZoneForm(definition: Pick<RawDefinition, "questions">): boolean {
	const acts = definition.questions.map(question => question.act);
	return acts.some(act => ZONE_ACTS.has(act)) && acts.every(act => ZONE_ACTS.has(act) || SHARED_ACTS.has(act));
}

/* ── The definition as the collector's engine reads it ────────────────────── */

/**
 * The authored definition as the engine reads it, with the schema's defaults filled in. Lenient on purpose:
 * a label being retyped can be empty for a moment, and the collector view should keep running through it.
 */
export function toForm(raw: RawDefinition): FormDefinition {
	return {
		version: raw.version,
		columnNaming: raw.columnNaming,
		title: raw.title,
		summary: raw.summary,
		source: raw.source,
		status: raw.status,
		inclusion: raw.inclusion,
		knownExportCollisions: raw.knownExportCollisions ?? [],
		protocolNotes: raw.protocolNotes ?? [],
		questions: raw.questions.map(
			(question): Question => ({
				...question,
				dateTime: question.dateTime
					? {
							...question.dateTime,
							dateFormat: question.dateTime.dateFormat ?? "iso",
							timeFormat: question.dateTime.timeFormat ?? "24h"
						}
					: undefined,
				dependsOn: question.dependsOn as Condition | undefined,
				hint: question.hint ? question.hint : undefined,
				options: question.options ?? [],
				columns: question.columns ?? 1,
				required: question.required ?? false
			})
		)
	};
}

/** Questions that carry an unresolved note from the study, or are waiting for an option list. */
export function flaggedQuestions(raw: Pick<RawDefinition, "questions">): { id: string; label: string; note: string }[] {
	return raw.questions.flatMap(question => {
		const note = question.protocolFlag || question.optionsPending;
		return note ? [{ id: question.id, label: question.label, note }] : [];
	});
}

/* ── Changes against the version before ───────────────────────────────────── */

export type ChangeField =
	| "Question Text"
	| "Question ID"
	| "Question order"
	| "Instructions to Observers"
	| "Required"
	| "Answer format"
	| "Options"
	| "Display rules"
	| "Number bounds"
	| "Number type"
	| "Date/time settings"
	| "Value source"
	| "Dataset column"
	| "New question";

export type QuestionChange = {
	readonly questionId: string;
	readonly field: ChangeField;
	readonly was: string;
	readonly now: string;
	/** "Required: yes · Single choice · options unchanged" */
	readonly detail: string;
};

/** Answer formats in the words the forms screens use. */
export const FORMAT_LABEL: Record<RawQuestion["kind"], string> = {
	one: "Allow single response only",
	many: "Allow multiple responses",
	text: "Open text field response",
	number: "Number response",
	dateTime: "Date/Time response"
};

function sameOptions(a: RawQuestion, b: RawQuestion): boolean {
	return JSON.stringify(a.options ?? []) === JSON.stringify(b.options ?? []);
}

/** A question's facts after the change, as the publication review states them. */
export function changeDetail(question: RawQuestion, base?: RawQuestion): string {
	const parts = [`Required: ${question.required ? "yes" : "no"}`, FORMAT_LABEL[question.kind]];
	if (question.kind === "one" || question.kind === "many") {
		if (question.dynamicFrom) parts.push("options follow an earlier answer");
		else parts.push(base && sameOptions(question, base) ? "options unchanged" : "options changed");
	} else if (question.kind === "text" && question.maxLength !== undefined) {
		parts.push(`up to ${question.maxLength} characters`);
	}
	return parts.join(" · ");
}

function temporalDetail(question: RawQuestion): string {
	const config = question.dateTime;
	return config
		? `${config.mode} · ${config.dateFormat ?? "iso"} · ${config.timeFormat ?? "24h"} · ${config.timeZone}`
		: "No date/time settings";
}
function sourceDetail(question: RawQuestion): string {
	return {
		manual: "Observer enters the answer",
		accountId: "Observer account ID",
		observerCode: "Captured observer initials/code",
		captureTime: "Observation capture time"
	}[question.valueSource ?? "manual"];
}

/** What changed on one question, field by field. An empty list means it is as the base has it. */
export function questionChanges(question: RawQuestion, base: RawQuestion | undefined): QuestionChange[] {
	const detail = changeDetail(question, base);
	if (!base) return [{ questionId: question.id, field: "New question", was: "", now: question.label, detail }];
	const changes: QuestionChange[] = [];
	const add = (field: ChangeField, was: string, now: string) =>
		changes.push({ questionId: question.id, field, was, now, detail });
	if (base.id !== question.id) add("Question ID", base.id, question.id);
	if (base.label !== question.label) add("Question Text", base.label, question.label);
	if ((base.hint ?? "") !== (question.hint ?? ""))
		add("Instructions to Observers", base.hint || "No instructions", question.hint || "No instructions");
	if ((base.required ?? false) !== (question.required ?? false))
		add(
			"Required",
			base.required ? "Response required when question is visible" : "Optional",
			question.required ? "Response required when question is visible" : "Optional"
		);
	if (base.kind !== question.kind) add("Answer format", FORMAT_LABEL[base.kind], FORMAT_LABEL[question.kind]);
	if (!sameOptions(question, base))
		add(
			"Options",
			(base.options ?? []).map(option => option.label).join(", "),
			(question.options ?? []).map(option => option.label).join(", ")
		);
	if (JSON.stringify(base.dependsOn) !== JSON.stringify(question.dependsOn))
		add(
			"Display rules",
			base.dependsOn ? "Conditional" : "Always visible",
			question.dependsOn ? "Conditional" : "Always visible"
		);
	if (JSON.stringify(base.dynamicFrom) !== JSON.stringify(question.dynamicFrom))
		add("Options", "Earlier answer choices", "Changed answer choices");
	if (base.min !== question.min || base.max !== question.max)
		add(
			"Number bounds",
			`${base.min ?? "No minimum"} to ${base.max ?? "No maximum"}`,
			`${question.min ?? "No minimum"} to ${question.max ?? "No maximum"}`
		);
	if ((base.numberMode ?? "integer") !== (question.numberMode ?? "integer"))
		add(
			"Number type",
			base.numberMode === "decimal" ? "Decimal number" : "Whole number",
			question.numberMode === "decimal" ? "Decimal number" : "Whole number"
		);
	if (JSON.stringify(base.dateTime) !== JSON.stringify(question.dateTime))
		add("Date/time settings", temporalDetail(base), temporalDetail(question));
	if ((base.valueSource ?? "manual") !== (question.valueSource ?? "manual"))
		add("Value source", sourceDetail(base), sourceDetail(question));
	if (base.exportColumn !== question.exportColumn)
		add("Dataset column", base.exportColumn || base.id, question.exportColumn || question.id);
	return changes;
}

export function previousQuestion(question: RawQuestion, base: RawDefinition | undefined): RawQuestion | undefined {
	if (!base) return undefined;
	const byId = base.questions.find(previous => previous.id === question.id);
	if (byId?.code === question.code) return byId;
	const byCode = base.questions.filter(previous => previous.code === question.code);
	return byCode.length === 1 ? byCode[0] : byId;
}

/** Every change in a draft against its base, in question order. A first version has no base: none. */
export function draftChanges(draft: RawDefinition, base: RawDefinition | undefined): QuestionChange[] {
	if (!base) return [];
	return draft.questions.flatMap((question, index) => {
		const previous = previousQuestion(question, base);
		const changes = questionChanges(question, previous);
		if (previous && base.questions.indexOf(previous) !== index)
			changes.push({
				questionId: question.id,
				field: "Question order",
				was: `Position ${base.questions.indexOf(previous) + 1}`,
				now: `Position ${index + 1}`,
				detail: changeDetail(question, previous)
			});
		return changes;
	});
}

/** The ids of the questions that differ from the base. */
export function changedIds(draft: RawDefinition, base: RawDefinition | undefined): Set<string> {
	return new Set(draftChanges(draft, base).map(change => change.questionId));
}

/** Questions of the base that the draft no longer has. */
export function removedQuestions(draft: RawDefinition, base: RawDefinition | undefined): RawQuestion[] {
	if (!base) return [];
	const kept = new Set(
		draft.questions.map(question => previousQuestion(question, base)).filter(question => question !== undefined)
	);
	return base.questions.filter(question => !kept.has(question));
}

/** Two digits, as the editor numbers questions: 01 … 12. */
export function questionNumber(index: number): string {
	return String(index + 1).padStart(2, "0");
}

/** Whether two definitions are the same as stored: key order does not matter, nothing else does. */
export function sameDefinition(a: unknown, b: unknown): boolean {
	return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, entry: unknown) => {
		if (entry && typeof entry === "object" && !Array.isArray(entry)) {
			return Object.fromEntries(Object.entries(entry).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
		}
		return entry;
	});
}

/* ── What publishing does for observers ───────────────────────────────────── */

export type Delivery = {
	readonly kind: "play" | "zone";
	/** What happens after publishing, for the page. */
	readonly text: string;
	/** The confirmation the manager ticks. */
	readonly confirm: string;
};

/**
 * How observers come to collect with a published version, as the collector does it
 * (`mobile/src/packages/hosted/prepare.ts`). A form reaches a device only through a site's map package,
 * which names its play form and its inventory form exactly; publishing a new version changes nothing for a
 * site until a package that names it is prepared and observers download the site again.
 */
export function deliveryOf(definition: Pick<RawDefinition, "questions">, code: string): Delivery {
	if (isZoneForm(definition))
		return {
			kind: "zone",
			text: `${code} asks only about a zone, so a map package can name it as the form for the Inventory round. Observers collect with it only through a map package that names it. A site keeps the inventory form its current map package names until you prepare a new package with ${code} and observers download the site again in the app.`,
			confirm: `I understand that ${code} cannot be edited once it is published, and that observers get it only through a new map package.`
		};
	return {
		kind: "play",
		text: `Observers collect with ${code} only through a map package that names it. A site keeps the version its current map package names until you prepare a new package with ${code} and observers download the site again in the app.`,
		confirm: `I understand that ${code} cannot be edited once it is published, and that observers get it only through a new map package.`
	};
}
