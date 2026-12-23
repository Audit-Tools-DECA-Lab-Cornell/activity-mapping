import assert from "node:assert/strict";
import test from "node:test";

import { PROJECT, uuid } from "./fixtures.mjs";
import { AGE1, entry, FOLLOWS, library, PLAY_TYPE, PROJECT_AGE1, RULE, SITE, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * What a library write answered, in the library's own words (write-result.ts, plan §2.3 and §2.4). Every
 * refusal is built the way the API client builds it (`parseApiError` on the status and the envelope), so a
 * case reads what the screen would get from the real contract, details included.
 */
const {
	blockerText: blockerTextOf,
	createCandidates,
	elsewhereText,
	fieldText,
	GONE_COPY,
	issueText: issueTextOf,
	itemOfPath,
	landedReplace,
	libraryFailure,
	libraryNames,
	refusalNames,
	refusedBefore,
	roleRefusal,
	STALE_COPY
} = await load("features/library/write-result.ts");
const { ApiError, apiRequestError, parseApiError, UNCONFIRMED_CHANGE_COPY, errorCopy } =
	await load("lib/api/errors.ts");

const OTHER_PROJECT = uuid(950);

/** An answer the API sent, as `call` would throw it. */
function answered(status, code, details, headers) {
	return parseApiError(status, { error: { code, message: "The server's own words.", details } }, headers);
}

/** A variable named in a refusal (`VariableLink`). */
function link(target, more = {}) {
	return {
		id: target.id,
		code: target.code,
		label: target.settings.label,
		level: target.level,
		organization_id: target.organization_id,
		project_id: target.project_id,
		site_id: target.site_id,
		...more
	};
}

/** Every sentence the cases produce, for the banned-words check at the end. */
const ALL_MESSAGES = [];
const kept = text => {
	ALL_MESSAGES.push(text);
	return text;
};
const issueText = (...args) => kept(issueTextOf(...args));
const blockerText = (...args) => kept(blockerTextOf(...args));
/** The failure, with its message kept. */
function failed(error, op) {
	const failure = libraryFailure(error, op);
	kept(failure.message);
	return failure;
}

test("a refusal says nothing changed and why; signed out reads as signed out", () => {
	const signedOut = failed(answered(401, "token_invalid", {}), "replace");
	assert.equal(signedOut.outcome, "refused");
	assert.equal(signedOut.httpStatus, 401);
	assert.equal(signedOut.message, `Nothing was saved. ${errorCopy.token_invalid}`);
	// Signed out before anything was sent: no status, still a refusal.
	const never = failed(new ApiError("token_invalid", "sign-in"), "delete");
	assert.equal(never.outcome, "refused");
	assert.equal(never.httpStatus, null);
	assert.equal(never.message, `Nothing was deleted. ${errorCopy.token_invalid}`);
});

test("403 says the role no longer allows it, in each operation's words", () => {
	const error = answered(403, "role_required", {});
	assert.equal(
		failed(error, "create").message,
		"You can no longer add variables to this library. Nothing was saved."
	);
	assert.equal(failed(error, "replace").message, "You can no longer change this variable. Nothing was saved.");
	assert.equal(failed(error, "delete").message, "You can no longer change this variable. Nothing was deleted.");
	assert.equal(failed(answered(403, "account_deleted", {}), "replace").outcome, "refused");
	assert.equal(failed(error, "replace").httpStatus, 403);
});

test("404 on a create is the site; on a change or a delete it is the variable", () => {
	const error = answered(404, "not_found", {});
	assert.equal(
		failed(error, "create").message,
		"That site is no longer in this project. Nothing was saved. Choose another level."
	);
	assert.equal(failed(error, "replace").message, GONE_COPY);
	assert.equal(failed(error, "delete").message, "This variable is no longer in the library.");
});

test("409 taken code carries the code, its level and the variable holding it", () => {
	const details = { code: "Shade1", level: "project", existing_variable_id: uuid(5) };
	const taken = failed(answered(409, "library_code_conflict", details), "create");
	assert.equal(taken.outcome, "refused");
	assert.equal(taken.message, "Shade1 is already a code in the Project library. Choose another code.");
	assert.deepEqual(taken.codeConflict, details);
	assert.equal(taken.blockers, null);
	// Details it cannot read: the same refusal in general words, never a guess.
	const unread = failed(answered(409, "library_code_conflict", { code: 3 }), "create");
	assert.equal(unread.codeConflict, null);
	assert.equal(unread.message, "That code is already in the library. Choose another code.");
});

test("409 dependency conflict carries its issues and blockers, or null blockers when it names none", () => {
	const issue = { kind: "option_missing", path: ["settings"], variable_ids: [RULE.id] };
	const details = { issues: [issue], variables: [link(RULE)], templates: [] };
	const conflict = failed(answered(409, "library_dependency_conflict", details), "replace");
	assert.equal(conflict.message, "This change would break another variable. Nothing was saved.");
	assert.deepEqual(conflict.issues, [issue]);
	assert.deepEqual(conflict.blockers, { variables: [link(RULE)], templates: [] });
	assert.equal(conflict.codeConflict, null);

	const unnamed = failed(answered(409, "library_dependency_conflict", { issues: [issue] }), "replace");
	assert.equal(unnamed.blockers, null);
	assert.equal(unnamed.message, "This change would break another variable. Nothing was saved.");
	assert.deepEqual(unnamed.issues, [issue]);
});

test("409 in use names its blockers, and says only that something uses it when it names none", () => {
	const named = failed(answered(409, "library_in_use", { variables: [link(RULE)], templates: [] }), "delete");
	assert.equal(named.message, "Other variables still use this variable. Nothing was deleted.");
	assert.deepEqual(
		named.blockers?.variables.map(item => item.code),
		["Climb1"]
	);

	for (const details of [{}, { variables: [], templates: [] }, { variables: "Climb1" }]) {
		const unnamed = failed(answered(409, "library_in_use", details), "delete");
		assert.equal(unnamed.blockers, null, JSON.stringify(details));
		assert.equal(
			unnamed.message,
			"Other variables still use this variable, so it was not deleted. Reload to see which."
		);
		assert.equal(unnamed.outcome, "refused");
	}
});

test("412 is stale in a change's words or a delete's; 413 and 428 say what to do", () => {
	const stale = answered(412, "revision_conflict", {});
	assert.equal(failed(stale, "replace").message, STALE_COPY);
	assert.equal(STALE_COPY, "This variable changed since you opened it. Reload to see the latest.");
	assert.equal(
		failed(stale, "delete").message,
		"This variable changed since you opened it. Nothing was deleted. Reload to see the latest."
	);
	assert.equal(
		failed(answered(413, "payload_too_large", {}), "replace").message,
		"Nothing was saved. This variable's settings are too long. Shorten its wording or answers."
	);
	const missing = answered(428, "precondition_required", {});
	assert.equal(failed(missing, "replace").message, "Nothing was saved. Reload this variable and try again.");
	assert.equal(failed(missing, "delete").message, "Nothing was deleted. Reload this variable and try again.");
	assert.equal(failed(missing, "delete").httpStatus, 428);
});

test("422 library_invalid carries its issues; validation_failed only the fields a screen has", () => {
	const issues = [
		{ kind: "duplicate_column", path: ["items", 1, "settings"], data_column: "Child_AgeRange" },
		{ kind: "reference_cycle", path: ["items"] }
	];
	const invalid = failed(answered(422, "library_invalid", { issues }), "create");
	assert.equal(invalid.message, "Nothing was saved. Check the variable settings and references.");
	assert.deepEqual(invalid.issues, issues);
	assert.deepEqual(invalid.fields, {});

	const fields = {
		fields: [
			{ id: "items.0.code", problem: "String should match pattern" },
			{ id: "items.0.client_key", problem: "String should match pattern" },
			{ id: "group", problem: "String should have at most 100 characters" },
			{ id: "section", problem: "Input should be 'Child'" }
		]
	};
	const highlighted = failed(answered(422, "validation_failed", fields), "create");
	assert.equal(highlighted.message, "Nothing was saved. Check the highlighted fields.");
	assert.deepEqual(highlighted.fields, {
		"items.0.code": "Start with a letter, then use letters, digits, - or _ (up to 100).",
		group: "Use 1 to 100 characters.",
		section: "Choose a form section."
	});
	assert.deepEqual(highlighted.issues, []);
	// No field this page shows: general words, and no field claims to be highlighted.
	const body = { fields: [{ id: "body", problem: "Delete does not accept a body" }] };
	const plain = failed(answered(422, "validation_failed", body), "delete");
	assert.deepEqual(plain.fields, {});
	assert.equal(plain.message, `Nothing was deleted. ${errorCopy.validation_failed}`);
});

test("429 says how long to wait; nothing changed", () => {
	const throttled = failed(answered(429, "rate_limited", {}, new Headers({ "Retry-After": "30" })), "replace");
	assert.equal(throttled.outcome, "refused");
	assert.equal(throttled.message, "Nothing was saved. Too many tries. Wait 30 seconds and try again.");
});

test("no answer, a 5xx or an answer it cannot read is unconfirmed and carries nothing", () => {
	const cases = [
		[answered(503, "storage_unavailable", { issues: [{ kind: "reference_cycle", path: ["items"] }] }), 503],
		[answered(500, "internal", {}), 500],
		[parseApiError(502, "<html>Bad gateway</html>"), 502],
		// A 4xx the client could not read may be a proxy's answer for a change that landed.
		[parseApiError(409, "<html>Conflict</html>"), 409],
		[apiRequestError(new TypeError("fetch failed")), null],
		[apiRequestError(new SyntaxError("Unexpected token")), null],
		[new Error("not an API failure"), null]
	];
	for (const op of ["create", "replace", "delete"])
		for (const [error, status] of cases) {
			const failure = failed(error, op);
			assert.equal(failure.outcome, "unconfirmed", `${op} ${status}`);
			assert.equal(failure.httpStatus, status);
			assert.equal(failure.message, UNCONFIRMED_CHANGE_COPY);
			assert.doesNotMatch(failure.message, /Nothing was/);
			assert.deepEqual(failure.issues, []);
			assert.equal(failure.blockers, null);
			assert.equal(failure.codeConflict, null);
		}
});

test("a read again says only why, never that something was or was not saved", () => {
	assert.equal(failed(answered(403, "role_required", {}), "read").message, errorCopy.role_required);
	assert.equal(failed(answered(503, "storage_unavailable", {}), "read").message, errorCopy.storage_unavailable);
	assert.equal(failed(answered(503, "storage_unavailable", {}), "read").outcome, "unconfirmed");
	for (const message of [
		failed(answered(404, "not_found", {}), "read").message,
		failed(new Error("lost"), "read").message
	])
		assert.doesNotMatch(message, /saved|deleted/);
});

test("refusals made before sending: input it could not read, and a role that changed", () => {
	assert.deepEqual(refusedBefore("create", "validation_failed", "Check the highlighted fields."), {
		status: "failed",
		outcome: "refused",
		httpStatus: null,
		code: "validation_failed",
		message: "Nothing was saved. Check the highlighted fields.",
		fields: {},
		issues: [],
		blockers: null,
		codeConflict: null
	});
	assert.equal(refusedBefore("read", "role_required", "Only viewers.").message, "Only viewers.");
	assert.equal(roleRefusal("delete").message, "You can no longer change this variable. Nothing was deleted.");
	assert.equal(roleRefusal("create").code, "role_required");
	ALL_MESSAGES.push(roleRefusal("create").message, roleRefusal("replace").message);
	assert.equal(fieldText("items.1.code"), "Start with a letter, then use letters, digits, - or _ (up to 100).");
	assert.equal(fieldText("items.0.client_key"), null);
});

test("an issue's item comes from its path; a change's own settings and the whole request have none", () => {
	assert.equal(itemOfPath(["items", 1, "settings", "dependsOn", "question"]), 1);
	assert.equal(itemOfPath(["items", 0, "code"]), 0);
	assert.equal(itemOfPath(["items"]), null);
	assert.equal(itemOfPath(["settings", "dynamicFrom"]), null);
});

/** Identities with letters, so a case that compares them case-blind can tell. */
const LETTERED_PROJECT = "7e630000-0000-4000-8000-0000000000ab";
const LETTERED_SITE = { id: "7e630000-0000-4000-8000-0000000051ae", code: "north", name: "North lot" };
const SWING = variable(
	"7e630000-0000-4000-8000-00000000beef",
	"Swing1",
	{ label: "Swing", exportColumn: "Swing", kind: "text", dependsOn: { kind: "answered", question: PLAY_TYPE.id } },
	{ level: "project" }
);
const LIBRARY = library([AGE1, PROJECT_AGE1, PLAY_TYPE, RULE, FOLLOWS, SWING]);
const NAMES = libraryNames(LIBRARY);

test("variables are named by code, with their level only where another shares it", () => {
	assert.equal(NAMES.get(AGE1.id), "Age1 (Universal)");
	assert.equal(NAMES.get(PROJECT_AGE1.id), "Age1 (Project)");
	assert.equal(NAMES.get(PLAY_TYPE.id), "PlayType1");
	assert.equal(libraryNames(null).size, 0);
});

test("each own issue in a sentence, naming the parent and answer from what was sent", () => {
	const at = (path, more = {}) => ({ kind: "option_missing", path, ...more });
	const sent = {
		items: [
			{ client_key: "parent", code: "Kind1", settings: { label: "Kind" } },
			{
				client_key: "question",
				code: "Climb2",
				settings: {
					dependsOn: {
						kind: "all",
						of: [
							{ kind: "answered", question: "new:parent" },
							{ kind: "equals", question: PLAY_TYPE.id, option: "physical" }
						]
					},
					dynamicFrom: { question: AGE1.id, sets: {} }
				}
			}
		]
	};
	const rule = ["items", 1, "settings", "dependsOn", "of", 1, "question"];
	assert.equal(
		issueText(at(rule), NAMES, sent),
		"Its display rule needs the answer “physical” on PlayType1, which the library's PlayType1 does not have."
	);
	// A parent saved in the same request is named by the code sent for it.
	assert.equal(
		issueText(
			{ kind: "reference_type", path: ["items", 1, "settings", "dependsOn", "of", 0, "question"] },
			NAMES,
			sent
		),
		"Its display rule does not fit Kind1's answer format."
	);
	// Answer options that follow a parent say so, with the repeated code's level.
	assert.equal(
		issueText(at(["items", 1, "settings", "dynamicFrom", "question"]), NAMES, sent),
		"Its answer options need an answer on Age1 (Universal), which the library's Age1 (Universal) does not have."
	);
	// A change's own settings (PUT) are found the same way.
	const put = {
		group: "G",
		section: "Play",
		settings: { dependsOn: { kind: "equals", question: RULE.id, option: "x" } }
	};
	assert.equal(
		issueText({ kind: "reference_type", path: ["settings", "dependsOn", "question"] }, NAMES, put),
		"Its display rule does not fit Climb1's answer format."
	);
	// Nothing sent, or a parent the read does not list: never its UUID.
	assert.equal(
		issueText(at(rule), NAMES),
		"Its display rule needs an answer that the variable it uses does not have."
	);
	const unknown = { settings: { dependsOn: { kind: "equals", question: uuid(999), option: "a" } } };
	const text = issueText({ kind: "reference_type", path: ["settings", "dependsOn", "question"] }, NAMES, unknown);
	assert.equal(text, "Its display rule does not fit the answer format of the variable it uses.");
	assert.doesNotMatch(text, /0000/);

	const plain = kind => issueText({ kind, path: ["items", 0, "settings", "dependsOn", "question"] }, NAMES);
	assert.equal(
		plain("reference_scope"),
		"Its display rule can only use variables on the same level or a higher one."
	);
	assert.equal(plain("reference_unavailable"), "Its display rule uses a variable that is no longer in the library.");
	assert.equal(
		issueText({ kind: "reference_unavailable", path: ["settings", "dynamicFrom", "question"] }, NAMES),
		"Its answer options follow a variable that is no longer in the library."
	);
	assert.equal(plain("reference_cycle"), "Two variables' display rules would depend on each other.");
	assert.equal(
		issueText({ kind: "duplicate_variable", path: ["items", 1, "code"] }, NAMES),
		"The two variables need different codes."
	);
	assert.equal(plain("invalid_settings"), "Check the variable settings and references.");
	assert.equal(plain("immutable_field"), "Check the variable settings and references.");
});

test("a shared data column names the column: its own on a create, the dependent's on a conflict", () => {
	assert.equal(
		issueText({ kind: "duplicate_column", path: ["items", 0, "settings"], data_column: "Child_AgeRange" }, NAMES),
		"It and the variables its display rule or answers need would share the data column Child_AgeRange."
	);
	assert.equal(
		issueText({ kind: "duplicate_column", path: ["settings"] }, NAMES),
		"It and the variables its display rule or answers need would share a data column."
	);
	const dependent = { kind: "duplicate_column", path: ["settings"], variable_ids: [RULE.id], data_column: "Shade" };
	assert.equal(
		issueText(dependent, NAMES),
		"Climb1 and the variables its display rule or answers need would share the data column Shade."
	);
	// A dependent the read does not list (another project's) is never shown by its UUID.
	assert.equal(
		issueText({ ...dependent, variable_ids: [uuid(998)] }, NAMES),
		"Another variable and the variables its display rule or answers need would share the data column Shade."
	);
});

test("a conflict's other issues are about the dependent it breaks, never call it the parent", () => {
	const of = kind => issueText({ kind, path: ["settings"], variable_ids: [SWING.id.toUpperCase()] }, NAMES);
	assert.equal(of("option_missing"), "Swing1 needs an answer this change removes.");
	assert.equal(of("reference_type"), "Swing1 would no longer fit this variable's answer format.");
	assert.equal(of("reference_scope"), "Swing1 would no longer work with this change.");
	assert.doesNotMatch(of("option_missing"), /on Swing1|library's Swing1/);
});

test("a blocker line says what needs this variable and what to change first", () => {
	const context = { library: LIBRARY, projectId: PROJECT, variableId: PLAY_TYPE.id };
	assert.equal(
		blockerText(link(RULE), context),
		"Climb1's display rule needs this variable. Change that rule first."
	);
	assert.equal(
		blockerText(link(FOLLOWS), context),
		"PlaySub1's answers follow this variable. Change PlaySub1 first."
	);
	// A rule and answers that both need it read as the rule.
	const both = variable(uuid(132), "Both1", { ...FOLLOWS.settings, dependsOn: RULE.settings.dependsOn });
	assert.equal(
		blockerText(link(both), { ...context, library: library([PLAY_TYPE, both]) }),
		"Both1's display rule needs this variable. Change that rule first."
	);
	// Not in the read: only named, by the code the refusal gave.
	const away = { ...link(RULE), id: uuid(997), code: "Swing4", project_id: OTHER_PROJECT };
	assert.equal(
		blockerText(away, context),
		"Swing4 uses this variable. Change Swing4 first. It is in another project."
	);
	assert.equal(
		blockerText(
			{ ...away, project_id: LETTERED_PROJECT.toUpperCase() },
			{ ...context, projectId: LETTERED_PROJECT }
		),
		"Swing4 uses this variable. Change Swing4 first."
	);
	// On the organization's page a project's variable is in one of its projects.
	assert.equal(
		blockerText(away, { ...context, projectId: null }),
		"Swing4 uses this variable. Change Swing4 first. It is in one of this organization's projects."
	);
	// A repeated code keeps its level.
	const ageRule = variable(
		uuid(133),
		"Age1",
		{ ...RULE.settings, dependsOn: { kind: "answered", question: PLAY_TYPE.id } },
		{ level: "site", site: SITE.id }
	);
	const repeated = library([AGE1, PLAY_TYPE, ageRule], [SITE]);
	assert.equal(
		blockerText(link(ageRule), { ...context, library: repeated }),
		"Age1 (Site · Fall Creek)'s display rule needs this variable. Change that rule first."
	);
});

test("a variable the read does not list is named by the code the API sent, and said to be elsewhere", () => {
	const read = library([entry(AGE1)]);
	const away = link(PROJECT_AGE1, { id: uuid(951), code: "Kind2", project_id: OTHER_PROJECT });
	const names = refusalNames(read, [away, link(AGE1, { code: "Renamed" })]);
	assert.equal(names.get(uuid(951)), "Kind2");
	assert.equal(names.get(AGE1.id.toLowerCase()), AGE1.code, "one the read lists keeps the read's name");
	assert.equal(
		issueText({ kind: "option_missing", path: ["settings", "options"], variable_ids: [uuid(951)] }, names),
		"Kind2 needs an answer this change removes."
	);

	assert.equal(kept(elsewhereText(away, PROJECT)), " It is in another project.");
	assert.equal(kept(elsewhereText(away, null)), " It is in one of this organization's projects.");
	assert.equal(elsewhereText(away, OTHER_PROJECT.toUpperCase()), "", "this page's own project needs no words");
	assert.equal(elsewhereText(link(AGE1, { project_id: null }), PROJECT), "", "nor does one with no project");
});

test("a blocker that would share a data column says so, even when it needs this variable only through another", () => {
	const leaf = { ...link(RULE), id: uuid(996), code: "Leaf1" };
	const issues = [
		{ kind: "duplicate_column", path: ["settings"], variable_ids: [RULE.id], data_column: "Climb_Height" },
		{ kind: "duplicate_column", path: ["settings"], variable_ids: [leaf.id], data_column: "Climb_Height" },
		{ kind: "duplicate_column", path: ["settings"], variable_ids: [leaf.id], data_column: "Shade" }
	];
	const context = { library: LIBRARY, projectId: PROJECT, variableId: PLAY_TYPE.id, issues };
	assert.equal(
		blockerText(link(RULE), context),
		"Climb1 and the variables its display rule or answers need would share the data column Climb_Height."
	);
	assert.equal(
		blockerText(leaf, context),
		"Leaf1 and the variables its display rule or answers need would share the data columns Climb_Height and Shade."
	);
	// Another kind of issue keeps the usual line.
	const other = [{ kind: "option_missing", path: ["settings"], variable_ids: [RULE.id] }];
	assert.equal(
		blockerText(link(RULE), { ...context, issues: other }),
		"Climb1's display rule needs this variable. Change that rule first."
	);
});

const LOADED = {
	...PLAY_TYPE,
	revision: 3,
	etag: `"library-variable:${PLAY_TYPE.id}:3"`,
	created_at: "2026-12-01T10:00:00Z",
	updated_at: "2026-12-10T10:00:00Z"
};
const SENT = {
	group: PLAY_TYPE.group,
	section: PLAY_TYPE.section,
	settings: { ...PLAY_TYPE.settings, label: "Main play type", hint: "Pick one" }
};
const reread = (revision, settings, more = {}) => ({
	...LOADED,
	revision,
	etag: `"library-variable:${PLAY_TYPE.id}:${revision}"`,
	settings,
	...more
});

test("a lost change is saved only when the next revision holds exactly what was sent", () => {
	// Key order and absent-versus-null do not matter; the stored copy is the API's re-dump.
	const stored = Object.fromEntries(Object.entries({ ...SENT.settings, required: null }).reverse());
	assert.equal(landedReplace(SENT, 3, reread(4, stored)), "saved");
	assert.equal(landedReplace(SENT, 3, reread(3, LOADED.settings)), "unchanged");
	// Someone else's revision, or ours and then another: never adopted as this page's save.
	assert.equal(landedReplace(SENT, 3, reread(4, { ...SENT.settings, label: "Their wording" })), "changed");
	assert.equal(landedReplace(SENT, 3, reread(5, SENT.settings)), "changed");
	assert.equal(landedReplace(SENT, 3, reread(4, SENT.settings, { group: "Other group" })), "changed");
	assert.equal(landedReplace(SENT, 3, reread(4, SENT.settings, { section: "Child" })), "changed");
	// Answer order is part of the variable.
	const options = [...SENT.settings.options].reverse();
	assert.equal(landedReplace(SENT, 3, reread(4, { ...SENT.settings, options })), "changed");
});

test("after a lost create, a candidate is the same level, site and exact code, and nothing else", () => {
	const projectShade = variable(
		uuid(310),
		"Shade1",
		{ label: "Shade", exportColumn: "Shade", kind: "text" },
		{ level: "project" }
	);
	const siteShade = variable(
		uuid(410),
		"Shade1",
		{ label: "Shade", exportColumn: "Shade", kind: "text" },
		{ level: "site", site: LETTERED_SITE.id }
	);
	const orgShade = variable(
		uuid(210),
		"Shade1",
		{ label: "Shade", exportColumn: "Shade", kind: "text" },
		{ level: "organization" }
	);
	const read = library([AGE1, orgShade, projectShade, siteShade, entry(PROJECT_AGE1)], [LETTERED_SITE]);
	const found = items =>
		createCandidates(read, items).map(({ client_key, entry: hit }) => [client_key, hit?.variable.id ?? null]);

	assert.deepEqual(
		found([
			{ client_key: "parent", level: "project", code: "Shade1" },
			{ client_key: "question", level: "site", site_id: LETTERED_SITE.id.toUpperCase(), code: "Shade1" }
		]),
		[
			["parent", projectShade.id],
			["question", siteShade.id]
		]
	);
	assert.deepEqual(found([{ client_key: "variable", level: "organization", code: "Shade1" }]), [
		["variable", orgShade.id]
	]);
	// Another site, another case, or a level with none: no candidate.
	assert.deepEqual(found([{ client_key: "variable", level: "site", site_id: uuid(701), code: "Shade1" }]), [
		["variable", null]
	]);
	assert.deepEqual(found([{ client_key: "variable", level: "project", code: "shade1" }]), [["variable", null]]);
	assert.deepEqual(found([{ client_key: "variable", level: "organization", code: "Age1" }]), [["variable", null]]);
});

test("no message says draft, map package, file, library entry, UUID, server, HTTP or preview", () => {
	assert.ok(ALL_MESSAGES.length > 30, `only ${ALL_MESSAGES.length} messages were checked`);
	for (const message of ALL_MESSAGES)
		assert.doesNotMatch(message, /draft|map package|\bfile|library entry|uuid|server|http|preview/i, message);
});
