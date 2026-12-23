import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PROJECT, uuid } from "./fixtures.mjs";
import { ORG, PLAY_TYPE, RULE, SITE, variable } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * The library's Server Actions (WEB-63, WEB-66) with the real API client, mutations, reads and failure
 * mapping. Only Next's request context, the sign-in and the workspace index are replaced, and `fetch` is the
 * API: each case says what it answers and records every request that reached it, so a case can count them.
 */
const state = { project: null, org: null, workspaceDown: false, requests: [], answer: null, revalidated: [] };
globalThis.__libraryActions = state;
const src = new URL("../../src/", import.meta.url);
const mocks = new Map([
	["server-only", ""],
	["next/cache", "export const revalidatePath=(...args)=>globalThis.__libraryActions.revalidated.push(args);"],
	["lib/supabase/config.ts", "export const supabaseConfig=()=>({});"],
	[
		"lib/supabase/server.ts",
		'export const createClient=async()=>({auth:{getClaims:async()=>({data:{claims:{sub:"manager"}}}),getSession:async()=>({data:{session:{access_token:"synthetic"}}})}});'
	],
	[
		"lib/api/workspace.ts",
		`import {ApiError} from ${JSON.stringify(new URL("lib/api/errors.ts", src).href)};
		const down=()=>{if(globalThis.__libraryActions.workspaceDown) throw new ApiError("storage_unavailable","retry");};
		export const resolveProject=async(org,code)=>{down();const p=globalThis.__libraryActions.project;return p&&org==="web-acceptance"&&code==="play-study"?p:null;};
		export const resolveOrg=async slug=>{down();const o=globalThis.__libraryActions.org;return o&&slug==="web-acceptance"?o:null;};`
	]
]);
registerHooks({
	resolve(specifier, context, next) {
		if (mocks.has(specifier)) return { url: `library-actions-test:${specifier}`, shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		const relative = url.startsWith(src.href)
			? url.slice(src.href.length)
			: url.replace(/^library-actions-test:/, "");
		if (mocks.has(relative)) return { format: "module", source: mocks.get(relative), shortCircuit: true };
		if (url.endsWith(".json"))
			return {
				format: "module",
				source: `export default ${readFileSync(fileURLToPath(url), "utf8")}`,
				shortCircuit: true
			};
		return next(url, context);
	}
});

process.env.DECAMARK_API_URL = "http://library.test";
const actions = await load("features/library/actions.ts");
const { createVariablesAction, deleteVariableAction, readLibraryAction, readVariableAction, replaceVariableAction } =
	actions;
const { errorCopy, UNCONFIRMED_CHANGE_COPY } = await load("lib/api/errors.ts");
const { STALE_COPY } = await load("features/library/write-result.ts");

const PROJECT_ID = PROJECT;
const ORG_ID = ORG;
const PROJECT_SCOPE = { kind: "project", org: "web-acceptance", project: "play-study" };
const ORG_SCOPE = { kind: "organization", org: "web-acceptance" };
const MANAGER = { id: PROJECT_ID, orgId: ORG_ID, orgSlug: "web-acceptance", code: "play-study", name: "Play study" };
const OWNER = { id: ORG_ID, slug: "web-acceptance", name: "Web acceptance" };

const etagOf = (target, revision = target.revision) => `"library-variable:${target.id}:${revision}"`;
const detailOf = (target, revision = target.revision) => ({
	...target,
	revision,
	etag: etagOf(target, revision),
	created_at: "2026-12-18T09:00:00Z",
	updated_at: "2026-12-18T09:00:00Z"
});
// Identities with letters, so a case that compares them case-blind can tell.
const SHADE = variable(
	"7e630000-0000-4000-8000-00000000abcd",
	"Shade1",
	{ label: "Shade", exportColumn: "Shade", kind: "text" },
	{ level: "project" }
);
const LOADED = detailOf(SHADE, 2);
const SETTINGS = {
	label: "Shade",
	exportColumn: "Shade",
	kind: "text",
	source: "Added in Activity Maps — no workbook row"
};
const ITEM = {
	client_key: "variable",
	level: "project",
	code: "Shade1",
	group: "Climate",
	section: "Climate",
	settings: SETTINGS
};

/** Who is signed in: a project role and an organization role. */
function signedIn(projectRole, orgRole = "member") {
	state.project = projectRole ? { ...MANAGER, role: projectRole } : null;
	state.org = { ...OWNER, role: orgRole };
	state.workspaceDown = false;
	state.requests = [];
	state.revalidated = [];
}

const envelope = (status, code, details = {}) =>
	Response.json({ error: { code, message: "The server's own words.", details } }, { status });

globalThis.fetch = async request => {
	const url = new URL(request.url);
	const sent = {
		method: request.method,
		path: url.pathname,
		query: url.search,
		ifMatch: request.headers.get("if-match"),
		hasBody: request.body !== null,
		body: request.body === null ? "" : await request.text()
	};
	state.requests.push(sent);
	return state.answer(sent);
};

/** Every request answered the same way. */
const answering = respond => {
	state.answer = respond;
};

test("a create posts {items} to its library's route once, without If-Match, and keeps each row's key", async () => {
	signedIn("manager");
	const created = detailOf(SHADE, 1);
	answering(() => Response.json({ variables: [{ client_key: "variable", variable: created }] }, { status: 201 }));
	const result = await createVariablesAction({ scope: PROJECT_SCOPE, items: [ITEM] });

	assert.deepEqual(result, { status: "done", created: [{ client_key: "variable", variable: created }] });
	assert.equal(state.requests.length, 1);
	const [post] = state.requests;
	assert.equal(post.method, "POST");
	assert.equal(post.path, `/v1/projects/${PROJECT_ID}/library/variables`);
	assert.equal(post.query, "");
	assert.equal(post.ifMatch, null, "a create names no revision");
	assert.deepEqual(JSON.parse(post.body), { items: [ITEM] });
	assert.equal("site_id" in JSON.parse(post.body).items[0], false, "only a site's variable names a site");
	// Every page of the organization shows its variables again, once the create is known to have landed.
	assert.deepEqual(state.revalidated, [["/o/web-acceptance", "layout"]]);
});

test("a pair goes to one site's library in one request, and the organization's own route takes its own", async () => {
	signedIn("manager");
	const site = "7e630000-0000-4000-8000-0000000051ae";
	const parent = { ...ITEM, client_key: "parent", level: "site", site_id: site.toUpperCase(), code: "Kind1" };
	const child = {
		...ITEM,
		client_key: "question",
		level: "site",
		site_id: site.toUpperCase(),
		settings: { ...SETTINGS, dependsOn: { kind: "answered", question: "new:parent" } }
	};
	const created = key => ({
		client_key: key,
		variable: detailOf({ ...SHADE, id: uuid(key === "parent" ? 411 : 412) }, 1)
	});
	// The answer comes back in its own order; each row keeps its own key.
	answering(() => Response.json({ variables: [created("question"), created("parent")] }, { status: 201 }));
	const pair = await createVariablesAction({ scope: PROJECT_SCOPE, items: [parent, child] });
	assert.deepEqual(
		pair.created.map(row => [row.client_key, row.variable.id]),
		[
			["question", uuid(412)],
			["parent", uuid(411)]
		]
	);
	assert.equal(state.requests.length, 1);
	assert.deepEqual(
		JSON.parse(state.requests[0].body).items.map(item => [item.client_key, item.site_id]),
		[
			["parent", site],
			["question", site]
		]
	);

	signedIn(null, "admin");
	const organization = { ...ITEM, level: "organization" };
	answering(() =>
		Response.json({ variables: [{ client_key: "variable", variable: detailOf(SHADE, 1) }] }, { status: 201 })
	);
	assert.equal((await createVariablesAction({ scope: ORG_SCOPE, items: [organization] })).status, "done");
	assert.equal(state.requests[0].path, `/v1/orgs/${ORG_ID}/library/variables`);
	assert.equal(state.requests[0].ifMatch, null);
	assert.deepEqual(JSON.parse(state.requests[0].body), { items: [organization] });
});

test("a change and a delete send exactly the loaded If-Match, once; a delete sends no body", async () => {
	signedIn("manager");
	const saved = detailOf({ ...SHADE, group: "Shade and sun" }, 3);
	answering(() => Response.json(saved));
	const body = { group: "Shade and sun", section: "Climate", settings: SETTINGS };
	const replaced = await replaceVariableAction({
		scope: PROJECT_SCOPE,
		variable: SHADE.id.toUpperCase(),
		etag: LOADED.etag,
		body
	});
	assert.deepEqual(replaced, { status: "done", detail: saved });
	assert.equal(state.requests.length, 1);
	const [put] = state.requests;
	assert.equal(put.method, "PUT");
	assert.equal(put.path, `/v1/projects/${PROJECT_ID}/library/variables/${SHADE.id}`);
	assert.equal(put.ifMatch, LOADED.etag);
	assert.deepEqual(JSON.parse(put.body), body);
	assert.deepEqual(state.revalidated, [["/o/web-acceptance", "layout"]]);

	signedIn("manager");
	answering(() => new Response(null, { status: 204 }));
	const deleted = await deleteVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id, etag: saved.etag });
	assert.deepEqual(deleted, { status: "done" });
	assert.equal(state.requests.length, 1);
	const [removal] = state.requests;
	assert.equal(removal.method, "DELETE");
	assert.equal(removal.path, `/v1/projects/${PROJECT_ID}/library/variables/${SHADE.id}`);
	assert.equal(removal.ifMatch, saved.etag);
	assert.equal(removal.hasBody, false, "the API refuses a delete with a body");
	assert.equal(removal.body, "");

	signedIn(null, "owner");
	answering(sent => (sent.method === "PUT" ? Response.json(saved) : new Response(null, { status: 204 })));
	await replaceVariableAction({ scope: ORG_SCOPE, variable: SHADE.id, etag: LOADED.etag, body });
	await deleteVariableAction({ scope: ORG_SCOPE, variable: SHADE.id, etag: LOADED.etag });
	assert.deepEqual(
		state.requests.map(sent => [sent.method, sent.path, sent.ifMatch]),
		[
			["PUT", `/v1/orgs/${ORG_ID}/library/variables/${SHADE.id}`, LOADED.etag],
			["DELETE", `/v1/orgs/${ORG_ID}/library/variables/${SHADE.id}`, LOADED.etag]
		]
	);
});

test("a group is counted in characters, as its field and the API count it", async () => {
	signedIn("manager");
	// Each is one character and two UTF-16 units.
	const most = "\u{1d524}".repeat(100);
	assert.equal(most.length, 200);
	const body = { section: "Climate", settings: SETTINGS };
	const replace = group =>
		replaceVariableAction({
			scope: PROJECT_SCOPE,
			variable: SHADE.id,
			etag: LOADED.etag,
			body: { ...body, group }
		});
	answering(({ method }) => {
		const saved = detailOf({ ...SHADE, group: most }, 3);
		return method === "PUT"
			? Response.json(saved)
			: Response.json({ variables: [{ client_key: "variable", variable: saved }] }, { status: 201 });
	});
	const created = await createVariablesAction({ scope: PROJECT_SCOPE, items: [{ ...ITEM, group: most }] });
	assert.equal(created.status, "done");
	assert.equal((await replace(most)).status, "done");
	assert.deepEqual(
		state.requests.map(({ body: sent }) => JSON.parse(sent)).map(sent => (sent.items?.[0] ?? sent).group),
		[most, most]
	);

	state.requests = [];
	const over = `${most}\u{1d524}`;
	const refused = await createVariablesAction({ scope: PROJECT_SCOPE, items: [{ ...ITEM, group: over }] });
	assert.deepEqual(refused.fields, { "items.0.group": "Use 1 to 100 characters." });
	assert.deepEqual((await replace(over)).fields, { group: "Use 1 to 100 characters." });
	assert.equal(state.requests.length, 0);
});

test("input it cannot read is refused before anything is sent", async () => {
	signedIn("manager", "owner");
	answering(() => assert.fail("nothing may be sent"));
	const refusedCreate = async (items, scope = PROJECT_SCOPE) => {
		const result = await createVariablesAction({ scope, items });
		assert.equal(result.status, "failed", JSON.stringify(items));
		assert.equal(result.outcome, "refused");
		assert.equal(result.code, "validation_failed");
		assert.equal(result.httpStatus, null);
		return result;
	};
	await refusedCreate([{ ...ITEM, level: "site" }]);
	await refusedCreate([{ ...ITEM, site_id: SITE.id }]);
	await refusedCreate([{ ...ITEM, level: "site", site_id: null }]);
	await refusedCreate([ITEM], ORG_SCOPE);
	await refusedCreate([ITEM, { ...ITEM, code: "Shade2" }]);
	await refusedCreate([ITEM, { ...ITEM, client_key: "parent", level: "site", site_id: SITE.id }]);
	await refusedCreate([ITEM, { ...ITEM, client_key: "b" }, { ...ITEM, client_key: "c" }]);
	await refusedCreate([]);
	await refusedCreate([{ ...ITEM, client_key: "Variable" }]);
	const digit = await refusedCreate([{ ...ITEM, code: "1st_visit" }]);
	assert.deepEqual(digit.fields, {
		"items.0.code": "Start with a letter, then use letters, digits, - or _ (up to 100)."
	});
	assert.equal(digit.message, "Nothing was saved. Check the highlighted fields.");

	const body = { group: "Climate", section: "Climate", settings: SETTINGS };
	for (const request of [
		{ variable: SHADE.id, etag: `W/${LOADED.etag}`, body },
		{ variable: SHADE.id, etag: `"form-draft:${SHADE.id}:2"`, body },
		{ variable: "Shade1", etag: LOADED.etag, body },
		{ variable: SHADE.id, etag: LOADED.etag, body: { ...body, section: "Kitchen" } }
	]) {
		const result = await replaceVariableAction({ scope: PROJECT_SCOPE, ...request });
		assert.equal(result.outcome, "refused", JSON.stringify(request));
		assert.equal(result.code, "validation_failed");
	}
	// A change's field is keyed as the API keys it: `group`, not `body.group`.
	const group = await replaceVariableAction({
		scope: PROJECT_SCOPE,
		variable: SHADE.id,
		etag: LOADED.etag,
		body: { ...body, group: "" }
	});
	assert.deepEqual(group.fields, { group: "Use 1 to 100 characters." });

	const unnamed = await deleteVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id, etag: "" });
	assert.equal(unnamed.outcome, "refused");
	assert.equal(
		unnamed.message,
		"Nothing was deleted. The request was not understood. Reload the page and try again."
	);
	assert.equal(state.requests.length, 0);
});

test("the role is checked again before anything is sent", async () => {
	answering(() => assert.fail("nothing may be sent"));
	const change = {
		create: scope =>
			createVariablesAction({
				scope,
				items: [{ ...ITEM, level: scope.kind === "project" ? "project" : "organization" }]
			}),
		replace: scope =>
			replaceVariableAction({
				scope,
				variable: SHADE.id,
				etag: LOADED.etag,
				body: { group: "G", section: "Play", settings: SETTINGS }
			}),
		delete: scope => deleteVariableAction({ scope, variable: SHADE.id, etag: LOADED.etag })
	};
	const NO_LONGER = {
		create: "You can no longer add variables to this library. Nothing was saved.",
		replace: "You can no longer change this variable. Nothing was saved.",
		delete: "You can no longer change this variable. Nothing was deleted."
	};
	// A project viewer, and an organization member on the organization's library.
	for (const [role, scope] of [
		["viewer", PROJECT_SCOPE],
		["observer", PROJECT_SCOPE],
		["manager", ORG_SCOPE]
	]) {
		signedIn(role, "member");
		for (const [op, send] of Object.entries(change)) {
			const result = await send(scope);
			assert.equal(result.outcome, "refused", `${role} ${op}`);
			assert.equal(result.code, "role_required");
			assert.equal(result.message, NO_LONGER[op]);
		}
	}
	// A project manager may not add to the Organization library, from either route.
	signedIn("manager", "member");
	const organization = await createVariablesAction({
		scope: PROJECT_SCOPE,
		items: [{ ...ITEM, level: "organization" }]
	});
	assert.equal(organization.code, "role_required");
	assert.equal(
		organization.message,
		"Nothing was saved. Only organization owners and admins can add variables to the Organization library."
	);
	// Reads: an observer cannot read the project's library, nor a member the organization's.
	signedIn("observer", "member");
	const unread = await readVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id });
	assert.equal(unread.failure.message, "Only project managers and viewers can open the project library.");
	signedIn("manager", "member");
	assert.equal(
		(await readLibraryAction({ scope: ORG_SCOPE })).failure.message,
		"Only organization owners and admins can open the organization library."
	);
	// No such project, or a workspace that could not be read: nothing was sent, so it is a refusal.
	signedIn(null, "owner");
	const missing = await change.delete(PROJECT_SCOPE);
	assert.equal(missing.code, "not_found");
	assert.equal(missing.message, "Nothing was deleted. This project is no longer there.");
	signedIn("manager", "owner");
	state.workspaceDown = true;
	const down = await change.replace(PROJECT_SCOPE);
	assert.equal(down.outcome, "refused");
	assert.equal(down.message, `Nothing was saved. ${errorCopy.storage_unavailable}`);
	assert.equal(state.requests.length, 0);

	// The organization's owners and admins add Organization variables from a project's library too.
	signedIn("viewer", "admin");
	answering(() =>
		Response.json({ variables: [{ client_key: "variable", variable: detailOf(SHADE, 1) }] }, { status: 201 })
	);
	const owned = await createVariablesAction({ scope: PROJECT_SCOPE, items: [{ ...ITEM, level: "organization" }] });
	assert.equal(owned.status, "done");
	assert.equal(state.requests.length, 1);
});

test("an answer that is lost or fails on Activity Maps' side is unconfirmed, and nothing is sent again", async () => {
	const body = { group: "G", section: "Play", settings: SETTINGS };
	const cases = [
		["no answer", () => Promise.reject(new TypeError("fetch failed")), null],
		["503", () => envelope(503, "storage_unavailable"), 503],
		["500 unreadable", () => new Response("<html>Bad gateway</html>", { status: 500 }), 500]
	];
	for (const [name, respond, status] of cases) {
		for (const [op, send] of [
			[
				"replace",
				() => replaceVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id, etag: LOADED.etag, body })
			],
			["delete", () => deleteVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id, etag: LOADED.etag })],
			["create", () => createVariablesAction({ scope: PROJECT_SCOPE, items: [ITEM] })]
		]) {
			signedIn("manager");
			answering(respond);
			const result = await send();
			assert.equal(result.outcome, "unconfirmed", `${name} ${op}`);
			assert.equal(result.httpStatus, status);
			assert.equal(result.message, UNCONFIRMED_CHANGE_COPY);
			assert.equal(state.requests.length, 1, `${name} ${op} is sent once`);
			assert.deepEqual(state.revalidated, []);
		}
	}
	// A create answered with a body this page cannot read may have landed: unconfirmed, never refused.
	signedIn("manager");
	answering(() => Response.json({ variables: [{ client_key: "variable", variable: SHADE }] }, { status: 201 }));
	const unread = await createVariablesAction({ scope: PROJECT_SCOPE, items: [ITEM] });
	assert.equal(unread.outcome, "unconfirmed");
	assert.equal(state.requests.length, 1);
});

test("a refusal crosses the action boundary with everything the API named", async () => {
	const body = { group: "G", section: "Play", settings: SETTINGS };
	const replace = () =>
		replaceVariableAction({ scope: PROJECT_SCOPE, variable: PLAY_TYPE.id, etag: etagOf(PLAY_TYPE), body });
	const plain = result => {
		// Plain data only: what a Server Action returns is serialised on its way to the page.
		assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
		assert.deepEqual(structuredClone(result), result);
		assert.equal(Object.getPrototypeOf(result), Object.prototype);
	};

	signedIn("manager");
	const blocker = {
		id: RULE.id,
		code: RULE.code,
		label: RULE.settings.label,
		level: "universal",
		organization_id: null,
		project_id: null,
		site_id: null
	};
	const issues = [
		{ kind: "duplicate_column", path: ["settings"], variable_ids: [RULE.id], data_column: "Climb_Height" }
	];
	answering(() => envelope(409, "library_dependency_conflict", { issues, variables: [blocker], templates: [] }));
	const conflict = await replace();
	assert.equal(conflict.outcome, "refused");
	assert.equal(conflict.httpStatus, 409);
	assert.equal(conflict.code, "library_dependency_conflict");
	assert.deepEqual(conflict.issues, issues);
	assert.deepEqual(conflict.blockers, { variables: [blocker], templates: [] });
	assert.deepEqual(state.revalidated, [], "a refusal changed nothing");
	plain(conflict);

	signedIn("manager");
	const taken = { code: "Shade1", level: "project", existing_variable_id: uuid(5) };
	answering(() => envelope(409, "library_code_conflict", taken));
	const codeConflict = await createVariablesAction({ scope: PROJECT_SCOPE, items: [ITEM] });
	assert.deepEqual(codeConflict.codeConflict, taken);
	assert.equal(codeConflict.message, "Shade1 is already a code in the Project library. Choose another code.");
	plain(codeConflict);

	signedIn("manager");
	const invalid = [{ kind: "duplicate_column", path: ["items", 0, "settings"], data_column: "Shade" }];
	answering(() => envelope(422, "library_invalid", { issues: invalid }));
	const refused = await createVariablesAction({ scope: PROJECT_SCOPE, items: [ITEM] });
	assert.deepEqual(refused.issues, invalid);
	assert.equal(refused.httpStatus, 422);
	plain(refused);

	signedIn("manager");
	answering(() => envelope(422, "validation_failed", { fields: [{ id: "items.0.code", problem: "pattern" }] }));
	assert.deepEqual((await createVariablesAction({ scope: PROJECT_SCOPE, items: [ITEM] })).fields, {
		"items.0.code": "Start with a letter, then use letters, digits, - or _ (up to 100)."
	});

	signedIn("manager");
	answering(() => envelope(409, "library_in_use", { variables: [blocker], templates: [] }));
	const inUse = await deleteVariableAction({ scope: PROJECT_SCOPE, variable: PLAY_TYPE.id, etag: etagOf(PLAY_TYPE) });
	assert.deepEqual(inUse.blockers?.variables, [blocker]);
	plain(inUse);

	signedIn("manager");
	answering(() => envelope(412, "revision_conflict"));
	const stale = await replace();
	assert.equal(stale.message, STALE_COPY);
	assert.equal(stale.httpStatus, 412);
	assert.equal(state.requests.length, 1, "a stale change is not sent again");
});

test("a variable is read again with where it is used; one no longer there is gone", async () => {
	const usage = { can_edit: false, used_in_forms: 0, forms: [], templates: [], dependent_variables: [] };
	signedIn("viewer");
	answering(sent => (sent.path.endsWith("/usage") ? Response.json(usage) : Response.json(LOADED)));
	const read = await readVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id.toUpperCase() });
	assert.deepEqual(read, { status: "done", detail: LOADED, usage: { ok: true, data: usage } });
	assert.deepEqual(state.requests.map(sent => [sent.method, sent.path]).sort(), [
		["GET", `/v1/projects/${PROJECT_ID}/library/variables/${SHADE.id}`],
		["GET", `/v1/projects/${PROJECT_ID}/library/variables/${SHADE.id}/usage`]
	]);
	assert.deepEqual(state.revalidated, [], "a read refreshes nothing");

	// Where it is used may fail on its own; the variable is still read.
	signedIn("viewer");
	answering(sent => (sent.path.endsWith("/usage") ? envelope(503, "storage_unavailable") : Response.json(LOADED)));
	const partly = await readVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id });
	assert.equal(partly.status, "done");
	assert.equal(partly.usage.ok, false);

	signedIn("viewer");
	answering(sent => (sent.path.endsWith("/usage") ? envelope(404, "not_found") : envelope(404, "not_found")));
	assert.deepEqual(await readVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id }), { status: "gone" });

	signedIn("viewer");
	answering(() => envelope(503, "storage_unavailable"));
	const failed = await readVariableAction({ scope: PROJECT_SCOPE, variable: SHADE.id });
	assert.equal(failed.status, "failed");
	assert.equal(failed.failure.outcome, "unconfirmed");
	assert.equal(failed.failure.message, errorCopy.storage_unavailable);

	signedIn(null, "admin");
	const list = { context: { organization_id: ORG_ID }, sites: [], variables: [] };
	answering(() => Response.json(list));
	assert.deepEqual(await readLibraryAction({ scope: ORG_SCOPE }), { status: "done", library: list });
	assert.deepEqual(
		state.requests.map(sent => [sent.method, sent.path]),
		[["GET", `/v1/orgs/${ORG_ID}/library/variables`]]
	);
});
