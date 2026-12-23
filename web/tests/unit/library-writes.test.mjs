import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { PROJECT, uuid } from "./fixtures.mjs";
import { AGE1, ORG, SITE } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * WEB-63's create and edit and WEB-66's Save to library: `createVariablesAction` and `replaceVariableAction` with
 * the API's side replaced (the project and organization lookups, the variable read and the two writes). The role is
 * checked before anything is sent; refusals come back with the library's details; a create whose answer never came
 * back is reported as unconfirmed for the screen to check; a save whose answer never came back is checked by reading
 * the variable, never by saving again.
 */
const src = new URL("../../src/", import.meta.url);
const api = {
	project: { id: PROJECT, orgId: ORG, orgSlug: "deca", code: "fall-study", name: "Fall study", role: "manager" },
	org: { id: ORG, slug: "deca", name: "DECA", role: "member" },
	creates: [],
	replaces: [],
	reads: [],
	revalidated: [],
	createVariables: async () => [],
	replaceVariable: async () => ({}),
	readVariable: async () => ({})
};
globalThis.__libraryWrites = api;

const MOCKS = {
	"lib/api/workspace.ts": `
		export const resolveProject = async () => globalThis.__libraryWrites.project;
		export const resolveOrg = async () => globalThis.__libraryWrites.org;`,
	"features/library/write.ts": `
		export const deleteVariable = async () => { throw new Error("not used here"); };
		export const createVariables = (...args) => {
			globalThis.__libraryWrites.creates.push(args);
			return globalThis.__libraryWrites.createVariables(...args);
		};
		export const replaceVariable = (...args) => {
			globalThis.__libraryWrites.replaces.push(args);
			return globalThis.__libraryWrites.replaceVariable(...args);
		};`,
	"features/library/read.ts": `
		export const readProjectLibrary = async () => { throw new Error("not used here"); };
		export const readLibrary = async () => { throw new Error("not used here"); };
		export const readVariable = (...args) => {
			globalThis.__libraryWrites.reads.push(args);
			return globalThis.__libraryWrites.readVariable(...args);
		};`
};
registerHooks({
	resolve(specifier, context, next) {
		if (specifier === "next/cache") return { url: "writes-test:next-cache", shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url === "writes-test:next-cache")
			return {
				format: "module",
				shortCircuit: true,
				source: "export const revalidatePath = (...args) => globalThis.__libraryWrites.revalidated.push(args);"
			};
		for (const [path, source] of Object.entries(MOCKS))
			if (url === new URL(path, src).href) return { format: "module", shortCircuit: true, source };
		return next(url, context);
	}
});

const { checkReplaceAction, createVariablesAction, replaceVariableAction } = await load("features/library/actions.ts");
const { ApiError, parseApiError } = await load("lib/api/errors.ts");

const ETAG = `"library-variable:${AGE1.id}:3"`;
const SETTINGS = { label: "Benches", exportColumn: "Benches", kind: "text", source: "Added in Activity Mapper" };
const item = (more = {}) => ({
	client_key: "variable",
	level: "project",
	code: "Bench1",
	group: "Setting Details",
	section: "Setting",
	settings: SETTINGS,
	...more
});
const saved = (more = {}) => ({
	id: uuid(450),
	level: "project",
	organization_id: ORG,
	project_id: PROJECT,
	site_id: null,
	code: "Bench1",
	group: "Setting Details",
	section: "Setting",
	revision: 1,
	settings: SETTINGS,
	etag: `"library-variable:${uuid(450)}:1"`,
	created_at: "2026-12-23T12:00:00Z",
	updated_at: "2026-12-23T12:00:00Z",
	...more
});
const refusal = (status, code, details) =>
	parseApiError(status, { error: { code, message: "Server words, never shown.", details } });

function reset({ projectRole = "manager", orgRole = "member" } = {}) {
	api.project = { ...api.project, role: projectRole };
	api.org = { ...api.org, role: orgRole };
	api.creates.length = 0;
	api.replaces.length = 0;
	api.reads.length = 0;
	api.revalidated.length = 0;
	api.createVariables = async () => [{ clientKey: "variable", variable: saved() }];
	api.replaceVariable = async () => saved({ revision: 4, etag: `"library-variable:${AGE1.id}:4"` });
	api.readVariable = async () => saved({ revision: 3 });
}

/* ── Create ───────────────────────────────────────────────────────────────── */

test("a manager creates a Project or Site variable here, and the library pages refresh", async () => {
	reset();
	const result = await createVariablesAction({ org: "deca", project: "fall-study", items: [item()] });
	assert.equal(result.status, "created");
	assert.equal(result.variables[0].clientKey, "variable");
	assert.deepEqual(api.creates, [["project", PROJECT, [item()]]]);
	assert.deepEqual(api.revalidated, [["/o/deca", "layout"]]);
	await createVariablesAction({
		org: "deca",
		project: "fall-study",
		items: [item({ level: "site", site_id: SITE.id })]
	});
	assert.equal(api.creates.length, 2);
});

test("a parent and its child go in one request to one library, and nothing is sent otherwise", async () => {
	reset();
	const parent = item({ client_key: "parent", code: "Bench0" });
	const child = item({
		client_key: "child",
		settings: { ...SETTINGS, dependsOn: { kind: "answered", question: "new:parent" } }
	});
	assert.equal(
		(await createVariablesAction({ org: "deca", project: "fall-study", items: [parent, child] })).status,
		"created"
	);
	assert.deepEqual(api.creates.at(-1)[2], [parent, child]);
	const split = await createVariablesAction({
		org: "deca",
		project: "fall-study",
		items: [parent, { ...child, level: "site", site_id: SITE.id }]
	});
	assert.equal(split.status, "failed");
	assert.match(split.message, /^Nothing was saved\. A variable and its parent are saved to the same library\./);
	const noSite = await createVariablesAction({
		org: "deca",
		project: "fall-study",
		items: [item({ level: "site" })]
	});
	assert.equal(noSite.status, "failed");
	assert.equal(api.creates.length, 1);
});

test("an Organization variable needs the organization's owner or admin, from either library", async () => {
	reset();
	const refused = await createVariablesAction({
		org: "deca",
		project: "fall-study",
		items: [item({ level: "organization" })]
	});
	assert.equal(refused.status, "failed");
	assert.match(refused.message, /owners and admins/);
	reset({ projectRole: "viewer" });
	assert.equal(
		(await createVariablesAction({ org: "deca", project: "fall-study", items: [item()] })).status,
		"failed"
	);
	assert.equal(api.creates.length, 0, "nothing the API would refuse is sent");
	reset({ projectRole: null, orgRole: "admin" });
	assert.equal(
		(await createVariablesAction({ org: "deca", items: [item({ level: "organization" })] })).status,
		"created"
	);
	assert.deepEqual(api.creates.at(-1).slice(0, 2), ["organization", ORG]);
});

test("a taken code and invalid settings come back as the library's refusals; other refusals say nothing was saved", async () => {
	reset();
	const taken = { code: "Bench1", level: "project", existing_variable_id: uuid(451) };
	api.createVariables = async () => {
		throw refusal(409, "library_code_conflict", taken);
	};
	assert.deepEqual(await createVariablesAction({ org: "deca", project: "fall-study", items: [item()] }), {
		status: "refused",
		refusal: { code: "library_code_conflict", taken }
	});
	api.createVariables = async () => {
		throw refusal(422, "library_invalid", { issues: [{ kind: "reference_scope", path: ["items", 0] }] });
	};
	const invalid = await createVariablesAction({ org: "deca", project: "fall-study", items: [item()] });
	assert.equal(invalid.refusal.code, "library_invalid");
	api.createVariables = async () => {
		throw new ApiError("role_required", "rejected", { status: 403 });
	};
	assert.deepEqual(await createVariablesAction({ org: "deca", project: "fall-study", items: [item()] }), {
		status: "failed",
		message: "Nothing was saved. Your role does not allow this. Ask a project manager."
	});
	assert.deepEqual(api.revalidated, []);
});

test("a create that was not answered is unconfirmed, and is not sent again", async () => {
	reset();
	for (const error of [
		new ApiError("storage_unavailable", "retry"),
		new ApiError("internal", "retry", { status: 500 })
	]) {
		api.createVariables = async () => {
			throw error;
		};
		assert.deepEqual(await createVariablesAction({ org: "deca", project: "fall-study", items: [item()] }), {
			status: "unconfirmed"
		});
	}
	assert.equal(api.creates.length, 2, "one request per press");
	assert.equal(api.reads.length, 0);
});

/* ── Replace ──────────────────────────────────────────────────────────────── */

const BODY = { group: "Setting Details", section: "Setting", settings: SETTINGS };
const replace = (more = {}) => ({
	org: "deca",
	project: "fall-study",
	variable: AGE1.id,
	level: "project",
	etag: ETAG,
	body: BODY,
	...more
});

test("a save sends the whole variable with the ETag the page read, and answers the new version", async () => {
	reset();
	const result = await replaceVariableAction(replace());
	assert.equal(result.status, "saved");
	assert.equal(result.variable.revision, 4);
	assert.deepEqual(api.replaces, [["project", PROJECT, AGE1.id, ETAG, BODY]]);
	assert.deepEqual(api.revalidated, [["/o/deca", "layout"]]);
});

test("a stale page, a refused change and a vanished variable each keep the edits and say why", async () => {
	reset();
	for (const status of [412, 428]) {
		api.replaceVariable = async () => {
			throw new ApiError(status === 412 ? "revision_conflict" : "precondition_required", "rejected", { status });
		};
		assert.deepEqual(await replaceVariableAction(replace()), { status: "stale" });
	}
	const blockers = {
		variables: [
			{
				id: uuid(130),
				code: "Climb1",
				label: "Climbing",
				level: "project",
				organization_id: ORG,
				project_id: PROJECT,
				site_id: null
			}
		],
		templates: []
	};
	api.replaceVariable = async () => {
		throw refusal(409, "library_dependency_conflict", {
			issues: [{ kind: "option_missing", path: ["settings", "options"], option_code: "yes" }],
			...blockers
		});
	};
	const conflict = await replaceVariableAction(replace());
	assert.equal(conflict.status, "refused");
	assert.deepEqual(conflict.refusal.blockers, blockers);
	api.replaceVariable = async () => {
		throw new ApiError("not_found", "rejected", { status: 404 });
	};
	assert.equal((await replaceVariableAction(replace())).status, "gone");
	assert.equal((await replaceVariableAction(replace({ etag: "*" }))).status, "stale");
	assert.equal(api.replaces.length, 4, "a malformed ETag is not sent");
	assert.equal(api.reads.length, 0);
	assert.deepEqual(api.revalidated, []);
});

test("a save that was not answered is checked by reading: saved, saved over, or unchanged", async () => {
	reset();
	api.replaceVariable = async () => {
		throw new ApiError("storage_unavailable", "retry");
	};
	// The variable holds exactly what was sent, settings in another key order: it landed.
	api.readVariable = async () =>
		saved({
			revision: 4,
			settings: { source: SETTINGS.source, kind: "text", exportColumn: "Benches", label: "Benches" }
		});
	assert.equal((await replaceVariableAction(replace())).status, "saved");
	// Someone else saved meanwhile.
	api.readVariable = async () => saved({ revision: 4, settings: { ...SETTINGS, label: "Benches (theirs)" } });
	assert.deepEqual(await replaceVariableAction(replace()), { status: "stale" });
	// More than one save landed: this one may have been the first, and changed since.
	api.readVariable = async () => saved({ revision: 5, settings: { ...SETTINGS, label: "Benches (theirs)" } });
	assert.deepEqual(await replaceVariableAction(replace()), { status: "stale", unsure: true });
	// Unchanged: nothing was saved.
	api.readVariable = async () => saved({ revision: 3, settings: { ...SETTINGS, label: "Old wording" } });
	const unchanged = await replaceVariableAction(replace());
	assert.equal(unchanged.status, "failed");
	assert.match(unchanged.message, /unchanged, so nothing was saved/);
	// The read is lost too: nothing is claimed.
	api.readVariable = async () => {
		throw new ApiError("storage_unavailable", "retry");
	};
	const unknown = await replaceVariableAction(replace());
	assert.match(unknown.message, /could not confirm the save/);
	assert.doesNotMatch(unknown.message, /Nothing was saved/);
	assert.equal(api.replaces.length, 5, "one save per press");
});

test("a save whose answer never reached the page is checked by reading, for anyone who can still read it", async () => {
	reset();
	api.readVariable = async () => saved({ revision: 4 });
	assert.equal((await checkReplaceAction(replace())).status, "saved");
	assert.deepEqual(api.revalidated, [["/o/deca", "layout"]], "the pages that show it are read again");
	// It may have landed before the variable was deleted, so nothing is claimed, and asking again would not tell.
	api.readVariable = async () => {
		throw new ApiError("not_found", "rejected", { status: 404 });
	};
	const gone = await checkReplaceAction(replace());
	assert.deepEqual([gone.status, gone.again], ["unconfirmed", false]);
	assert.match(gone.message, /could not confirm the save\. This variable is no longer in the library/);
	// No answer: worth asking again.
	api.readVariable = async () => {
		throw new ApiError("storage_unavailable", "retry");
	};
	const unanswered = await checkReplaceAction(replace());
	assert.deepEqual([unanswered.status, unanswered.again], ["unconfirmed", true]);
	// The role went meanwhile: said, without a read that would be refused.
	reset({ projectRole: "observer" });
	const refused = await checkReplaceAction(replace());
	assert.deepEqual([refused.status, refused.again], ["unconfirmed", false]);
	assert.doesNotMatch(refused.message, /Nothing was saved/);
	assert.deepEqual([api.reads.length, api.replaces.length], [0, 0], "a check never saves");
});
