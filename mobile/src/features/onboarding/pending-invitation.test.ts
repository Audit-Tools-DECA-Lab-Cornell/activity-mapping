import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
vi.mock("expo-sqlite/kv-store", () => ({
	default: {
		getItemSync: (key: string) => stored.get(key) ?? null,
		setItemSync: (key: string, value: string) => void stored.set(key, value),
		removeItemSync: (key: string) => stored.delete(key),
	},
}));

const {
	afterProfileStep,
	joinCodeFromLink,
	PENDING_INVITATION_MS,
	pendingInvitationMessage,
	pendingInvitationPlace,
	readPendingInvitationValue,
	serializePendingInvitation,
	wholeJoinCode,
} = await import("./pending-invitation");
const { forgetInvitation, PENDING_INVITATION_KEY, readPendingInvitation, rememberInvitation, takeFreshInvitation } =
	await import("./pending-invitation-store");
const { redirectSystemPath } = await import("@app/+native-intent");

// Keep the in-memory store tests within the real-time seven-day expiry window.
const NOW = Date.now();

describe("join codes from links", () => {
	it("reads the code from relative router paths and Expo development URLs", () => {
		expect(joinCodeFromLink("/join/maps-2026")).toBe("MAPS2026");
		expect(joinCodeFromLink("join/MAPS%202026")).toBe("MAPS2026");
		expect(joinCodeFromLink("/join?code=MAPS2026#top")).toBe("MAPS2026");
		expect(joinCodeFromLink("exp://192.168.0.2:8081/--/join/MAPS2026")).toBe("MAPS2026");
	});

	it("ignores other links and codes that are not whole", () => {
		expect(joinCodeFromLink("/play-study/riverside")).toBeNull();
		expect(joinCodeFromLink("/join/MAPS")).toBeNull();
		expect(joinCodeFromLink("/join")).toBeNull();
		expect(joinCodeFromLink("")).toBeNull();
	});

	it("keeps only whole codes", () => {
		expect(wholeJoinCode(" maps 2026 ")).toBe("MAPS2026");
		expect(wholeJoinCode("MAPS20")).toBeNull();
		expect(wholeJoinCode(undefined)).toBeNull();
	});
});

describe("incoming system links", () => {
	beforeEach(() => {
		forgetInvitation();
		stored.clear();
	});

	it.each([
		"activitymapper",
		"decamark",
	])("keeps %s join links waiting and leaves their paths unchanged", (scheme) => {
		const pathLink = `${scheme}://join/maps-2026`;
		expect(redirectSystemPath({ path: pathLink, initial: true })).toBe(pathLink);
		expect(readPendingInvitation()?.code).toBe("MAPS2026");

		forgetInvitation();
		const queryLink = `${scheme}://join?code=maps2026`;
		expect(redirectSystemPath({ path: queryLink, initial: false })).toBe(queryLink);
		expect(readPendingInvitation()?.code).toBe("MAPS2026");
	});

	it.each([
		"/",
		"activitymapper:///",
		"activitymapper://gallery?code=MAPS2026",
		"decamark://gallery?code=MAPS2026",
	])("passes %s through without keeping an invitation", (path) => {
		expect(redirectSystemPath({ path, initial: true })).toBe(path);
		expect(readPendingInvitation()).toBeNull();
		expect(stored.has(PENDING_INVITATION_KEY)).toBe(false);
	});
});

describe("the stored value", () => {
	it("round-trips a code with the time it arrived", () => {
		const value = serializePendingInvitation("maps-2026", NOW);
		expect(readPendingInvitationValue(value, NOW)).toEqual({ code: "MAPS2026", savedAt: NOW });
	});

	it("refuses a code that is not whole", () => {
		expect(serializePendingInvitation("MAPS", NOW)).toBeNull();
	});

	it("expires after seven days, and ignores a time far in the future", () => {
		const value = serializePendingInvitation("MAPS2026", NOW);
		expect(readPendingInvitationValue(value, NOW + PENDING_INVITATION_MS)).not.toBeNull();
		expect(readPendingInvitationValue(value, NOW + PENDING_INVITATION_MS + 1)).toBeNull();
		const ahead = serializePendingInvitation("MAPS2026", NOW + 2 * 24 * 60 * 60 * 1000);
		expect(readPendingInvitationValue(ahead, NOW)).toBeNull();
	});

	it("reads nothing from missing, broken or foreign values", () => {
		expect(readPendingInvitationValue(null, NOW)).toBeNull();
		expect(readPendingInvitationValue("{", NOW)).toBeNull();
		expect(readPendingInvitationValue('"MAPS2026"', NOW)).toBeNull();
		expect(readPendingInvitationValue(JSON.stringify({ code: 5, savedAt: NOW }), NOW)).toBeNull();
		expect(readPendingInvitationValue(JSON.stringify({ code: "MAPS", savedAt: NOW }), NOW)).toBeNull();
	});

	it("cleans a stored code the way the join field does", () => {
		const value = JSON.stringify({ code: "maps-2026", savedAt: NOW });
		expect(readPendingInvitationValue(value, NOW)?.code).toBe("MAPS2026");
	});
});

describe("the device store", () => {
	beforeEach(() => {
		forgetInvitation();
		stored.clear();
	});

	it("keeps a link's code durably and forgets it on request", () => {
		expect(rememberInvitation("maps2026", NOW)).toBe(true);
		expect(stored.get(PENDING_INVITATION_KEY)).toContain("MAPS2026");
		expect(readPendingInvitation(NOW)?.code).toBe("MAPS2026");
		forgetInvitation();
		expect(readPendingInvitation(NOW)).toBeNull();
		expect(stored.has(PENDING_INVITATION_KEY)).toBe(false);
	});

	it("does not keep a partial code", () => {
		expect(rememberInvitation("MAPS", NOW)).toBe(false);
		expect(readPendingInvitation(NOW)).toBeNull();
	});

	it("a newer link replaces an older one", () => {
		rememberInvitation("MAPS2026", NOW);
		rememberInvitation("PLAY2027", NOW + 1);
		expect(readPendingInvitation(NOW + 1)?.code).toBe("PLAY2027");
	});

	it("forgets a named code only when it is the one waiting", () => {
		rememberInvitation("MAPS2026", NOW);
		forgetInvitation("PLAY2027");
		expect(readPendingInvitation(NOW)?.code).toBe("MAPS2026");
		forgetInvitation("MAPS2026");
		expect(readPendingInvitation(NOW)).toBeNull();
	});

	it("hands a link that arrived while running to Projects once, while it still waits", () => {
		rememberInvitation("MAPS2026");
		expect(takeFreshInvitation()).toBe("MAPS2026");
		expect(takeFreshInvitation()).toBeNull();
		rememberInvitation("PLAY2027");
		forgetInvitation();
		expect(takeFreshInvitation()).toBeNull();
	});

	it("removes an expired code as it is read", () => {
		rememberInvitation("MAPS2026", NOW);
		expect(readPendingInvitation(NOW + PENDING_INVITATION_MS + 1)).toBeNull();
		expect(stored.has(PENDING_INVITATION_KEY)).toBe(false);
	});
});

describe("where a waiting invitation is shown", () => {
	const pending = { code: "MAPS2026", savedAt: NOW };

	it("follows the gate", () => {
		expect(pendingInvitationPlace("auth", pending)).toBe("auth");
		expect(pendingInvitationPlace("onboarding", pending)).toBe("onboarding");
		expect(pendingInvitationPlace("app", pending)).toBe("projects");
		expect(pendingInvitationPlace("hold", pending)).toBe("none");
		expect(pendingInvitationPlace("app", null)).toBe("none");
	});

	it("carries the profile step on to the invitation, the link's own code first", () => {
		expect(afterProfileStep("MAPS2026", null)).toEqual({
			pathname: "/invitation/[code]",
			code: "MAPS2026",
		});
		expect(afterProfileStep("", "PLAY2027")).toEqual({
			pathname: "/invitation/[code]",
			code: "PLAY2027",
		});
		expect(afterProfileStep("MAPS2026", "PLAY2027")).toMatchObject({ code: "MAPS2026" });
		expect(afterProfileStep("MAP", null)).toEqual({ pathname: "/join" });
		expect(afterProfileStep(undefined, undefined)).toEqual({ pathname: "/join" });
	});

	it("says what is waiting on the auth screens", () => {
		expect(pendingInvitationMessage("MAPS2026")).toBe(
			"Invitation MAPS2026 is waiting. Sign in or create an account to see it.",
		);
	});
});
