import { z } from "zod";

/**
 * The library read (BE-27) as the web uses it: every variable a project or an organization can see, and
 * the project's sites, in one response. It is checked before anything is shown: a response that does not
 * match is a failed read, never a partial list. Keys the web does not use are dropped.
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
	settings: settingsSchema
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
