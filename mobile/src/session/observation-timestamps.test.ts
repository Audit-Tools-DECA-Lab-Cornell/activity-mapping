import type { RefObject } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Coordinate, Placement, RoundContext } from "../domain/observation";
import { janetTestV1 } from "../forms/janet-test-v1.test-helper";
import { type SessionState, startSession } from "../forms/session";
import { readDraft } from "../storage/draft-store";
import { listObservations } from "../storage/observation-store";
import { memoryDatabase, owner } from "../storage/package-store.fixture";
import { persistDraft } from "./draft-persistence";
import { useObservationActions } from "./observation-actions";
import type { ObservationIdentity } from "./ownership";
import { boundSitePackage, installBound } from "./site-package.test-helper";

vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
afterEach(() => vi.useRealTimers());

async function harness(roundType: RoundContext["roundType"]) {
	const database = await memoryDatabase();
	await installBound(database.db, owner);
	const site = boundSitePackage();
	const zone = site.zones[0];
	if (!zone) throw new Error("Synthetic zone missing");
	const form = {
		...janetTestV1,
		version: "synthetic-timing-v1",
		questions: janetTestV1.questions
			.filter((question) => question.id === "play_event_summary")
			.map((question) => ({ ...question, required: false })),
	};
	const context: RoundContext = {
		packageId: site.id,
		packageVersion: site.version,
		zoneId: zone.id,
		zoneLabel: zone.label,
		roundType,
		freshPeriod: true,
		inheritedFrom: "",
	};
	const identity: RefObject<ObservationIdentity | null> = { current: null };
	const stateRef: RefObject<SessionState> = { current: startSession() };
	const committing: RefObject<boolean> = { current: false };
	const placementRef: RefObject<Placement["source"]> = { current: "hand" };
	let placed: Coordinate | null = null;
	const actions = () =>
		useObservationActions({
			database: database.db,
			key: owner,
			packageOwner: owner,
			sitePackage: site,
			zone,
			context,
			form,
			unreadableDraft: false,
			recovered: null,
			placed,
			initials: "QA",
			accountId: owner,
			identity,
			stateRef,
			committing,
			placementRef,
			holdIdentity: (value) => {
				identity.current = value;
			},
			setPlaced: (value) => {
				placed = value;
			},
			setPlacementSource: (value) => {
				placementRef.current = value;
			},
			setArmed: vi.fn(),
			setRecovered: vi.fn(),
			setStatus: vi.fn(),
			setSaves: vi.fn(),
			apply: (value) => {
				stateRef.current = value;
			},
			persist: (next, coordinate) =>
				persistDraft({
					database: database.db,
					key: owner,
					ready: true,
					site,
					context,
					owner: identity.current,
					formVersion: form.version,
					placement: placementRef.current,
					next,
					coordinate,
				}),
			wake: vi.fn(),
			current: () => true,
		});
	return { ...database, identity, actions, zone };
}

it.each([
	"standard",
	"reliability",
	"inventory",
] as const)("keeps the first %s start through adjustment, draft persistence and Save", async (round) => {
	const test = await harness(round);
	vi.useFakeTimers({ toFake: ["Date"] });
	try {
		vi.setSystemTime("2026-10-26T12:00:00Z");
		if (round === "inventory") test.actions().startZoneRecord();
		else test.actions().place(test.zone.centre);
		expect(test.identity.current?.startedAt).toBe("2026-10-26T12:00:00.000Z");
		vi.setSystemTime("2026-10-26T12:01:00Z");
		if (round === "inventory") test.actions().startZoneRecord();
		else test.actions().place(test.zone.centre);
		expect((await readDraft(test.db, owner))?.startedAt).toBe("2026-10-26T12:00:00.000Z");
		vi.setSystemTime("2026-10-26T12:02:00Z");
		expect(await test.actions().save()).toMatchObject({ ok: true });
		expect(await listObservations(test.db, owner)).toMatchObject([
			{
				startedAt: "2026-10-26T12:00:00.000Z",
				createdAt: "2026-10-26T12:02:00.000Z",
			},
		]);
		expect(await readDraft(test.db, owner)).toBeNull();
		expect(test.identity.current).toBeNull();
		vi.setSystemTime("2026-10-26T12:03:00Z");
		if (round === "inventory") test.actions().startZoneRecord();
		else test.actions().place(test.zone.centre);
		expect(test.identity.current?.startedAt).toBe("2026-10-26T12:03:00.000Z");
		expect((await readDraft(test.db, owner))?.startedAt).toBe("2026-10-26T12:03:00.000Z");
	} finally {
		test.sqlite.close();
	}
});

it("stamps a new start after discard without saving the abandoned observation", async () => {
	const test = await harness("standard");
	vi.useFakeTimers({ toFake: ["Date"] });
	try {
		vi.setSystemTime("2026-10-26T12:00:00Z");
		test.actions().place(test.zone.centre);
		test.actions().discard();
		await readDraft(test.db, owner);
		expect(test.identity.current).toBeNull();
		vi.setSystemTime("2026-10-26T12:01:00Z");
		test.actions().place(test.zone.centre);
		expect(test.identity.current?.startedAt).toBe("2026-10-26T12:01:00.000Z");
		expect(await listObservations(test.db, owner)).toEqual([]);
	} finally {
		test.sqlite.close();
	}
});

it("retains the start after a failed save and stamps observed time on the successful attempt", async () => {
	const test = await harness("standard");
	vi.useFakeTimers({ toFake: ["Date"] });
	try {
		vi.setSystemTime("2026-10-26T12:00:00Z");
		test.actions().place(test.zone.centre);
		test.sqlite.exec(
			"CREATE TEMP TRIGGER fail_save BEFORE INSERT ON observations BEGIN SELECT RAISE(ABORT, 'Synthetic failure'); END;",
		);
		vi.setSystemTime("2026-10-26T12:01:00Z");
		expect(await test.actions().save()).toMatchObject({ ok: false });
		expect((await readDraft(test.db, owner))?.startedAt).toBe("2026-10-26T12:00:00.000Z");
		test.sqlite.exec("DROP TRIGGER fail_save;");
		vi.setSystemTime("2026-10-26T12:02:00Z");
		expect(await test.actions().save()).toMatchObject({ ok: true });
		expect(await listObservations(test.db, owner)).toMatchObject([
			{
				startedAt: "2026-10-26T12:00:00.000Z",
				createdAt: "2026-10-26T12:02:00.000Z",
			},
		]);
	} finally {
		test.sqlite.close();
	}
});
