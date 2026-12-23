import { z } from "zod";
import { answerValueSchema, coordinateSchema, placementSchema, roundContextSchema } from "../domain/observation";
import { bindingMatchesContext, identityKey, packageBindingSchema } from "../domain/package-binding";
import { captureContextSchema } from "../forms/capture";
import { databaseTransaction, databaseWrite } from "./database-write";
import type { LocalDatabase } from "./observation-store";
import { requireAuthorizedPackage } from "./package-catalog-read";

/**
 * An observation in progress. Every answer is written here as it is tapped, so a force quit
 * costs nothing. Drafts are account-scoped and deliberately separate from the upload queue:
 * an incomplete form is not a record and must never reach the server.
 */
export const observationDraftSchema = z
	.object({
		schemaVersion: z.literal(2).optional(),
		capture: captureContextSchema.optional(),
		id: z.uuid(),
		/** The account scope that started it. Stored in the payload so recovery can verify it. */
		owner: z.string().min(1),
		formVersion: z.string().min(1),
		packageId: z.string().min(1),
		siteId: z.string().min(1),
		context: roundContextSchema,
		binding: packageBindingSchema,
		coordinates: coordinateSchema.nullable(),
		placement: placementSchema.nullable(),
		answers: z.record(z.string(), answerValueSchema),
		questionIndex: z.number().int().min(0),
		startedAt: z.iso.datetime(),
		updatedAt: z.iso.datetime(),
	})
	.strict()
	.refine(
		(draft) =>
			draft.siteId === draft.binding.siteId &&
			draft.packageId === draft.binding.packageId &&
			bindingMatchesContext(draft.binding, draft.context),
		"The frozen package binding must match the draft context.",
	);
export type ObservationDraft = Readonly<z.infer<typeof observationDraftSchema>>;

export function saveDraft(db: LocalDatabase, scope: string, draft: ObservationDraft): Promise<void> {
	const parsed = observationDraftSchema.parse(draft);
	if (parsed.owner !== scope) return Promise.reject(new DraftOwnerError());
	return databaseTransaction(db, async () => {
		const rows = z
			.array(z.object({ id: z.string() }))
			.parse(await db.getAllAsync("SELECT id FROM observation_drafts WHERE owner_scope = ?", scope));
		if (rows[0] && rows[0].id !== parsed.id) throw new DraftConflictError();
		await requireAuthorizedPackage(db, scope, parsed.binding);
		await db.runAsync(
			`INSERT INTO observation_drafts (owner_scope, id, updated_at, payload, package_key) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(owner_scope) DO UPDATE SET
         id = excluded.id, updated_at = excluded.updated_at, payload = excluded.payload, package_key = excluded.package_key`,
			scope,
			draft.id,
			draft.updatedAt,
			JSON.stringify(parsed),
			identityKey(parsed.binding),
		);
	});
}

class DraftOwnerError extends Error {
	constructor() {
		super("A draft cannot move between accounts.");
		this.name = "DraftOwnerError";
	}
}

export class DraftConflictError extends Error {
	constructor() {
		super("An unfinished draft is retained on this account. Resume or explicitly discard it first.");
		this.name = "DraftConflictError";
	}
}

export function hasDraft(db: LocalDatabase, scope: string): Promise<boolean> {
	return databaseWrite(db, async () => {
		const rows = z
			.array(z.object({ total: z.number().int().nonnegative() }))
			.parse(await db.getAllAsync("SELECT COUNT(*) total FROM observation_drafts WHERE owner_scope = ?", scope));
		return (rows[0]?.total ?? 0) > 0;
	});
}

export function readDraft(db: LocalDatabase, scope: string): Promise<ObservationDraft | null> {
	return databaseWrite(db, async () => {
		const rows = z
			.array(z.object({ payload: z.string() }))
			.parse(await db.getAllAsync("SELECT payload FROM observation_drafts WHERE owner_scope = ? LIMIT 1", scope));
		const row = rows[0];
		if (!row) return null;
		let payload: unknown;
		try {
			payload = JSON.parse(row.payload);
		} catch (error) {
			if (error instanceof SyntaxError) throw new DraftReadError();
			throw error;
		}
		const parsed = observationDraftSchema.safeParse(payload);
		if (!parsed.success || parsed.data.owner !== scope) throw new DraftReadError();
		return parsed.data;
	});
}

export function clearDraft(db: LocalDatabase, scope: string): Promise<void> {
	return databaseWrite(db, async () => {
		await db.runAsync("DELETE FROM observation_drafts WHERE owner_scope = ?", scope);
	});
}

/** How much of the draft is worth offering back, for the recovery prompt's own sentence. */
export function draftSummary(draft: ObservationDraft): string {
	const answers = Object.keys(draft.answers).length;
	const where = draft.coordinates
		? `A point at ${draft.coordinates[1].toFixed(4)}, ${draft.coordinates[0].toFixed(4)}`
		: "An observation with no point yet";
	const counted = `${answers} ${answers === 1 ? "answer" : "answers"}`;
	return `${where} with ${counted} was never saved. Answers are written to storage as you tap, so nothing waits on a save.`;
}

export class DraftReadError extends Error {
	constructor() {
		super(
			"This unfinished observation cannot be read by this build. Its data is retained; update the app or explicitly discard it before starting another.",
		);
		this.name = "DraftReadError";
	}
}
