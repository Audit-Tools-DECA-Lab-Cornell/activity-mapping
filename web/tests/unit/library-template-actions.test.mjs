import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { PROJECT, uuid } from "./fixtures.mjs";
import { ORG, PLAY_TYPE, RULE } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * WEB-69's template writes and WEB-70's New form, with the API's side replaced: the role is checked before anything
 * is sent; a save sends the whole template and the loaded ETag; refusals come back typed; a change whose answer
 * never came back is reported as unconfirmed for the screen to check by reading, never sent again; a form from a
 * template sends only the template's identity and the form's code and name.
 */
const src = new URL("../../src/", import.meta.url);
const TEMPLATE = uuid(600);
const ETAG = `"library-template:${TEMPLATE}:2"`;
const api = {
	project: { id: PROJECT, orgId: ORG, orgSlug: "deca", code: "fall-study", name: "Fall study", role: "manager" },
	org: { id: ORG, slug: "deca", name: "DECA", role: "owner" },
	calls: [],
	revalidated: [],
	respond: {}
};
globalThis.__templateActions = api;

function recorder(name) {
	return `export const ${name} = (...args) => {
		globalThis.__templateActions.calls.push(["${name}", args]);
		return globalThis.__templateActions.respond["${name}"](...args);
	};`;
}

const MOCKS = {
	"lib/api/workspace.ts": `
		export const resolveProject = async () => globalThis.__templateActions.project;
		export const resolveOrg = async () => globalThis.__templateActions.org;
		export const getFormVersion = async () => { throw new Error("not used here"); };`,
	"features/library/write.ts": ["createTemplate", "replaceTemplate", "deleteTemplate"].map(recorder).join("\n"),
	"features/library/read.ts": ["readTemplate", "readTemplates"].map(recorder).join("\n"),
	"lib/api/mutations.ts": [
		"createForm",
		"createFormFromTemplate",
		"createDraft",
		"discardDraft",
		"publishVersion",
		"retireVersion",
		"saveDraft"
	]
		.map(recorder)
		.join("\n")
};
registerHooks({
	resolve(specifier, context, next) {
		if (specifier === "next/cache") return { url: "template-actions-test:next-cache", shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url === "template-actions-test:next-cache")
			return {
				format: "module",
				shortCircuit: true,
				source: "export const revalidatePath = (...args) => globalThis.__templateActions.revalidated.push(args);"
			};
		for (const [path, source] of Object.entries(MOCKS))
			if (url === new URL(path, src).href) return { format: "module", shortCircuit: true, source };
		return next(url, context);
	}
});

const actions = await load("features/library/template-actions.ts");
const { createFormAction } = await load("features/forms/actions.ts");
const { ApiError, parseApiError } = await load("lib/api/errors.ts");

const refusal = (status, code, details) =>
	parseApiError(status, { error: { code, message: "Server words, never shown.", details } });
const LOST = () => new ApiError("storage_unavailable", "retry");
const BODY = {
	name: "Play study",
	description: "Climbing and play.",
	round: "standard",
	variable_ids: [PLAY_TYPE.id, RULE.id]
};
const stored = (more = {}) => ({
	id: TEMPLATE,
	level: "organization",
	organization_id: ORG,
	name: BODY.name,
	description: BODY.description,
	round: "standard",
	variable_count: 2,
	revision: 2,
	etag: ETAG,
	variable_ids: [...BODY.variable_ids],
	created_at: "2026-12-23T12:00:00Z",
	updated_at: "2026-12-23T12:00:00Z",
	...more
});

function reset({ orgRole = "owner", projectRole = "manager" } = {}) {
	api.org = { ...api.org, role: orgRole };
	api.project = { ...api.project, role: projectRole };
	api.calls.length = 0;
	api.revalidated.length = 0;
	api.respond = {
		createTemplate: async () => stored({ revision: 1, etag: `"library-template:${TEMPLATE}:1"` }),
		replaceTemplate: async () => stored({ revision: 3, etag: `"library-template:${TEMPLATE}:3"` }),
		deleteTemplate: async () => undefined,
		readTemplate: async () => stored(),
		readTemplates: async () => [],
		createForm: async () => ({ code: "blank-study-v1" }),
		createFormFromTemplate: async () => ({ code: "play-copy-v1" })
	};
}
const sent = name => api.calls.filter(([called]) => called === name).map(([, args]) => args);

/* ── Template writes ──────────────────────────────────────────────────────── */

test("an owner saves a new template whole; the organization's pages refresh", async () => {
	reset();
	const result = await actions.createTemplateAction({ org: "deca", ...BODY });
	assert.equal(result.status, "saved");
	assert.equal(result.template.revision, 1);
	assert.deepEqual(sent("createTemplate"), [[ORG, BODY]]);
	assert.deepEqual(api.revalidated, [["/o/deca", "layout"]]);
});

test("someone who is not an owner or admin is refused before anything is sent", async () => {
	reset({ orgRole: "member" });
	const result = await actions.createTemplateAction({ org: "deca", ...BODY });
	assert.deepEqual(result, {
		status: "failed",
		message: "Nothing was saved. Only organization owners and admins can change the organization's form templates."
	});
	assert.equal(api.calls.length, 0);
	const replace = await actions.replaceTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG, ...BODY });
	assert.equal(replace.status, "failed");
	const remove = await actions.deleteTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG });
	assert.equal(remove.status, "failed");
	assert.equal(api.calls.length, 0);
});

test("a body outside the API's limits is never sent", async () => {
	reset();
	for (const body of [
		{ ...BODY, name: "  " },
		{ ...BODY, variable_ids: [] },
		{ ...BODY, variable_ids: ["Age1"] },
		{ ...BODY, round: "reliability" },
		{ ...BODY, description: "x".repeat(1001) }
	]) {
		const result = await actions.createTemplateAction({ org: "deca", ...body });
		assert.equal(result.status, "failed");
	}
	assert.equal(api.calls.length, 0);
});

test("a template the API refuses comes back with the positions it named, nothing saved", async () => {
	reset();
	const issues = [{ kind: "parent_order", path: ["variable_ids", 1] }];
	api.respond.createTemplate = async () => {
		throw refusal(422, "library_invalid", { issues });
	};
	const result = await actions.createTemplateAction({ org: "deca", ...BODY });
	assert.deepEqual(result, { status: "invalid", issues });
	assert.deepEqual(api.revalidated, []);
});

test("a replace sends the loaded ETag; stale, missing and gone come back as such", async () => {
	reset();
	const saved = await actions.replaceTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG, ...BODY });
	assert.equal(saved.status, "saved");
	assert.deepEqual(sent("replaceTemplate"), [[ORG, TEMPLATE, ETAG, BODY]]);
	for (const [status, code] of [
		[412, "revision_conflict"],
		[428, "precondition_required"]
	]) {
		api.respond.replaceTemplate = async () => {
			throw refusal(status, code);
		};
		const result = await actions.replaceTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG, ...BODY });
		assert.deepEqual(result, {
			status: "stale",
			message: "Nothing was saved. This template changed since you opened it. Reload to see the latest."
		});
	}
	api.respond.replaceTemplate = async () => {
		throw refusal(404, "not_found");
	};
	assert.equal(
		(await actions.replaceTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG, ...BODY })).status,
		"gone"
	);
});

test("a replace with an ETag that is not a template's is refused as stale without sending", async () => {
	reset();
	const result = await actions.replaceTemplateAction({
		org: "deca",
		template: TEMPLATE,
		etag: `"library-variable:${TEMPLATE}:2"`,
		...BODY
	});
	assert.equal(result.status, "stale");
	assert.equal(api.calls.length, 0);
});

test("a save whose answer never came back is unconfirmed, and is not sent again", async () => {
	reset();
	api.respond.replaceTemplate = async () => {
		throw LOST();
	};
	const result = await actions.replaceTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG, ...BODY });
	assert.deepEqual(result, { status: "unconfirmed" });
	assert.equal(sent("replaceTemplate").length, 1);
	api.respond.createTemplate = async () => {
		throw LOST();
	};
	assert.deepEqual(await actions.createTemplateAction({ org: "deca", ...BODY }), { status: "unconfirmed" });
	assert.equal(sent("createTemplate").length, 1);
});

test("a delete sends the loaded ETag with no body; stale and unanswered deletes say so", async () => {
	reset();
	assert.deepEqual(await actions.deleteTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG }), {
		status: "deleted"
	});
	assert.deepEqual(sent("deleteTemplate"), [[ORG, TEMPLATE, ETAG]]);
	api.respond.deleteTemplate = async () => {
		throw refusal(412, "revision_conflict");
	};
	assert.equal((await actions.deleteTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG })).status, "stale");
	api.respond.deleteTemplate = async () => {
		throw LOST();
	};
	assert.deepEqual(await actions.deleteTemplateAction({ org: "deca", template: TEMPLATE, etag: ETAG }), {
		status: "unconfirmed"
	});
});

test("reading back: present, gone, and a project's viewer reads through the project", async () => {
	reset();
	const present = await actions.checkTemplateAction({ org: "deca", template: TEMPLATE });
	assert.equal(present.status, "present");
	assert.deepEqual(sent("readTemplate"), [["organization", ORG, TEMPLATE]]);
	api.respond.readTemplate = async () => {
		throw refusal(404, "not_found");
	};
	assert.deepEqual(await actions.checkTemplateAction({ org: "deca", template: TEMPLATE }), { status: "gone" });
	reset({ orgRole: "member", projectRole: "viewer" });
	const viewer = await actions.checkTemplateAction({ org: "deca", project: "fall-study", template: TEMPLATE });
	assert.equal(viewer.status, "present");
	assert.deepEqual(sent("readTemplate"), [["project", PROJECT, TEMPLATE]]);
	const orgRead = await actions.checkTemplateAction({ org: "deca", template: TEMPLATE });
	assert.equal(orgRead.status, "failed", "only owners and admins read the organization's library");
});

/* ── New form ─────────────────────────────────────────────────────────────── */

test("a form from a template sends only the template's identity, code and name", async () => {
	reset();
	const result = await createFormAction({
		org: "deca",
		project: "fall-study",
		start: { kind: "template", id: TEMPLATE },
		code: "play-copy",
		name: "Play copy"
	});
	assert.deepEqual(result, { status: "done", version: "play-copy-v1" });
	assert.deepEqual(sent("createFormFromTemplate"), [
		[PROJECT, { code: "play-copy", name: "Play copy", templateId: TEMPLATE }]
	]);
	assert.deepEqual(sent("createForm"), []);
});

test("a blank form sends its blank first draft", async () => {
	reset();
	const result = await createFormAction({
		org: "deca",
		project: "fall-study",
		start: { kind: "blank" },
		code: "blank-study",
		name: "Blank study"
	});
	assert.equal(result.status, "done");
	const [[projectId, body]] = sent("createForm");
	assert.equal(projectId, PROJECT);
	assert.equal(body.code, "blank-study");
	assert.equal(body.definition.version, "blank-study-v1");
	assert.equal(body.definition.questions.length, 1);
	assert.deepEqual(sent("createFormFromTemplate"), []);
});

test("a template that is gone, or no longer makes a valid form, is said in its own words", async () => {
	reset();
	const start = { kind: "template", id: TEMPLATE };
	api.respond.createFormFromTemplate = async () => {
		throw refusal(404, "not_found");
	};
	const gone = await createFormAction({ org: "deca", project: "fall-study", start, code: "play-copy", name: "Copy" });
	assert.match(gone.message, /^Nothing was created\. This form template is no longer available here/);
	api.respond.createFormFromTemplate = async () => {
		throw refusal(422, "library_invalid", { issues: [{ kind: "invalid_settings", path: ["variable_ids"] }] });
	};
	const invalid = await createFormAction({
		org: "deca",
		project: "fall-study",
		start,
		code: "play-copy",
		name: "Copy"
	});
	assert.match(invalid.message, /no longer make a form that passes the form checks/);
	api.respond.createFormFromTemplate = async () => {
		throw refusal(409, "conflict");
	};
	const taken = await createFormAction({
		org: "deca",
		project: "fall-study",
		start,
		code: "play-copy",
		name: "Copy"
	});
	assert.deepEqual(taken.fields, { code: "This project already has a form with this code." });
});

test("New form is for managers: a viewer is refused before anything is sent, and a bad template id is not sent", async () => {
	reset({ projectRole: "viewer" });
	const start = { kind: "template", id: TEMPLATE };
	const viewer = await createFormAction({
		org: "deca",
		project: "fall-study",
		start,
		code: "play-copy",
		name: "Copy"
	});
	assert.equal(viewer.status, "failed");
	reset();
	const bad = await createFormAction({
		org: "deca",
		project: "fall-study",
		start: { kind: "template", id: "behaviour-mapping" },
		code: "play-copy",
		name: "Copy"
	});
	assert.equal(bad.status, "failed");
	assert.equal(api.calls.length, 0);
});
