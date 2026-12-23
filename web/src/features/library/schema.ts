import { z } from "zod";

/**
 * The library read (BE-27) as the web uses it: every variable a project or an organization can see, and
 * the project's sites, in one response. It is checked before anything is shown: a response that does not
 * match is a failed read, never a partial list. Keys the web does not use are dropped. One variable's own
 * read, its usage and what a create answers (BE-29) are checked the same way.
 */

export const LEVELS = ["universal", "organization", "project", "site"] as const;
export const FORMATS = ["one", "many", "text", "number", "dateTime"] as const;
export const SECTIONS = ["Child", "Social", "Play", "Setting", "Climate", "Inventory", "Record"] as const;

export type Level = (typeof LEVELS)[number];
export type Format = (typeof FORMATS)[number];
export type Section = (typeof SECTIONS)[number];

/** A display rule as the library stores it: `question` names another variable by its UUID, not a form question. */
export type LibraryCondition =
	| { readonly kind: "answered"; readonly question: string }
	| { readonly kind: "equals"; readonly question: string; readonly option: string }
	| { readonly kind: "notEquals"; readonly question: string; readonly option: string }
	| { readonly kind: "includes"; readonly question: string; readonly option: string }
	| { readonly kind: "all"; readonly of: readonly LibraryCondition[] }
	| { readonly kind: "any"; readonly of: readonly LibraryCondition[] };

const conditionSchema: z.ZodType<LibraryCondition> = z.lazy(() =>
	z.union([
		z.object({ kind: z.literal("answered"), question: z.string().min(1) }),
		z.object({ kind: z.literal("equals"), question: z.string().min(1), option: z.string().min(1) }),
		z.object({ kind: z.literal("notEquals"), question: z.string().min(1), option: z.string().min(1) }),
		z.object({ kind: z.literal("includes"), question: z.string().min(1), option: z.string().min(1) }),
		z.object({ kind: z.literal("all"), of: z.array(conditionSchema).min(1) }),
		z.object({ kind: z.literal("any"), of: z.array(conditionSchema).min(1) })
	])
);

const optionSchema = z.object({ code: z.string().min(1), label: z.string().min(1) });

const optionSetSchema = z.object({
	code: z.string().min(1),
	exportColumn: z.string(),
	label: z.string().min(1),
	options: z.array(optionSchema)
});

/** Only label, exportColumn, kind and source are always sent; every other setting may be absent or null. */
const settingsSchema = z.object({
	label: z.string().min(1),
	exportColumn: z.string(),
	kind: z.enum(FORMATS),
	source: z.string(),
	hint: z.string().nullish(),
	options: z.array(optionSchema).nullish(),
	columns: z.number().int().nullish(),
	required: z.boolean().nullish(),
	dependsOn: conditionSchema.nullish(),
	dynamicFrom: z.object({ question: z.string().min(1), sets: z.record(z.string(), optionSetSchema) }).nullish(),
	dateTime: z
		.object({
			mode: z.enum(["date", "time", "dateTime"]),
			dateFormat: z.enum(["iso", "monthFirst", "dayFirst"]).optional(),
			timeFormat: z.enum(["12h", "24h"]).optional(),
			timeZone: z.string().min(1)
		})
		.nullish(),
	numberMode: z.enum(["integer", "decimal"]).nullish(),
	min: z.number().nullish(),
	max: z.number().nullish(),
	maxLength: z.number().int().nullish(),
	placeholder: z.string().nullish(),
	rows: z.number().int().nullish(),
	role: z.literal("observer").nullish(),
	valueSource: z.enum(["manual", "accountId", "observerCode", "captureTime"]).nullish(),
	openedBy: z.string().nullish(),
	protocolFlag: z.string().nullish(),
	optionsPending: z.string().nullish()
});

/** A variable's identity as the API writes it, and as a page address must carry it before anything is read. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The one revision a change may replace or delete (BE-29): `"library-variable:<id>:<revision>"`, quotes
 * included. Sent back exactly as it came, so a change made from an older copy is refused, never merged.
 */
export const ETAG = /^"library-variable:[0-9a-f-]{36}:[1-9][0-9]{0,15}"$/;

const variableSchema = z.object({
	/** The variable's identity. Two variables may share a code on different levels; never their id. */
	id: z.string().regex(UUID),
	level: z.enum(LEVELS),
	organization_id: z.string().nullish(),
	project_id: z.string().nullish(),
	site_id: z.string().nullish(),
	code: z.string().min(1),
	group: z.string().min(1),
	section: z.enum(SECTIONS),
	revision: z.number().int(),
	settings: settingsSchema,
	/** Every read carries these; optional here so a row written before them still parses. */
	etag: z.string().optional(),
	created_at: z.string().optional(),
	updated_at: z.string().optional()
});

/** One variable as its own page reads it: the revision a change must name is always there. */
export const variableDetailSchema = variableSchema.extend({
	etag: z.string().regex(ETAG),
	created_at: z.string(),
	updated_at: z.string()
});

/** Another variable named by its identity: one whose display rule or answers need this one, or a blocker. */
const linkSchema = z.object({
	id: z.string().regex(UUID),
	code: z.string().min(1),
	label: z.string(),
	level: z.enum(LEVELS),
	organization_id: z.string().nullish(),
	project_id: z.string().nullish(),
	site_id: z.string().nullish()
});

const usageVersionSchema = z.object({
	version_id: z.string(),
	version_code: z.string().min(1),
	version: z.number().int(),
	state: z.enum(["draft", "published", "retired"]),
	title: z.string().nullish()
});

const usageFormSchema = z.object({
	form_id: z.string(),
	form_code: z.string().min(1),
	name: z.string(),
	project_id: z.string(),
	project_code: z.string().min(1),
	organization_id: z.string(),
	organization_slug: z.string().min(1),
	/** Only the versions the person can open, newest first. */
	versions: z.array(usageVersionSchema)
});

/**
 * Where one variable is used, among what the person can open: saved forms, and the variables whose display
 * rule or answers need it. Narrower than what a delete or a change checks, which may name variables in
 * other projects, so an empty list never means it can be deleted. Templates stay empty until DB-24.
 */
export const usageSchema = z.object({
	can_edit: z.boolean(),
	used_in_forms: z.number().int().min(0),
	forms: z.array(usageFormSchema),
	templates: z.array(z.unknown()),
	dependent_variables: z.array(linkSchema)
});

/** What a create answers, in the order sent; each row is matched by its `client_key`, never its place. */
export const createdSchema = z.object({
	variables: z.array(z.object({ client_key: z.string().min(1), variable: variableDetailSchema }))
});

const entrySchema = z.object({
	variable: variableSchema,
	/** Forms in this project (or organization) whose questions carry this variable's source tag. */
	used_in_forms: z.number().int().min(0),
	can_edit: z.boolean()
});

const siteSchema = z.object({ id: z.string().min(1), code: z.string(), name: z.string() });

export const librarySchema = z.object({
	context: z.object({ organization_id: z.string(), project_id: z.string().nullish() }),
	/** Every site of the project, including those with no variables. Empty on the organization page. */
	sites: z.array(siteSchema),
	variables: z.array(entrySchema)
});

export type Library = z.infer<typeof librarySchema>;
export type LibraryEntry = Library["variables"][number];
export type LibraryVariable = LibraryEntry["variable"];
export type LibrarySettings = LibraryVariable["settings"];
export type LibrarySite = Library["sites"][number];
export type VariableDetail = z.infer<typeof variableDetailSchema>;
export type VariableUsage = z.infer<typeof usageSchema>;
export type VariableLink = VariableUsage["dependent_variables"][number];
export type CreatedVariables = z.infer<typeof createdSchema>;
