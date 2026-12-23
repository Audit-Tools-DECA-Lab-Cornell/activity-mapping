import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { PROJECT, uuid } from "./fixtures.mjs";
import { AGE1, ORG } from "./library-fixtures.mjs";
import { load } from "./support.mjs";

/**
 * WEB-63's delete action (`deleteVariableAction`) with the API's side replaced: the project and organization
 * lookups, the one variable read and the delete request itself. Every answer the contract names for
 * `DELETE {P|O}/variables/{id}` is played back, and the action must say what did and did not happen. The
 * role check comes first and sends nothing it knows will be refused; a lost reply is checked by reading,
 * never by deleting again.
 */
const src = new URL("../../src/", import.meta.url);
const api = {
	project: { id: PROJECT, orgId: ORG, orgSlug: "deca", code: "fall-study", name: "Fall study", role: "manager" },
	org: { id: ORG, slug: "deca", name: "DECA", role: "member" },
	deletes: [],
	reads: [],
	revalidated: [],
	deleteVariable: async () => undefined,
	readVariable: async () => ({ etag: ETAG, revision: 3 })
};
globalThis.__libraryDelete = api;

const MOCKS = {
	"lib/api/workspace.ts": `
		export const resolveProject = async () => globalThis.__libraryDelete.project;
		export const resolveOrg = async () => globalThis.__libraryDelete.org;`,
	"features/library/write.ts": `
		export const createVariables = async () => { throw new Error("not used here"); };
		export const replaceVariable = async () => { throw new Error("not used here"); };
		export const deleteVariable = (...args) => {
			globalThis.__libraryDelete.deletes.push(args);
			return globalThis.__libraryDelete.deleteVariable(...args);
		};`,
	"features/library/read.ts": `
		export const readProjectLibrary = async () => { throw new Error("not used here"); };
		export const readLibrary = async () => { throw new Error("not used here"); };
		export const readVariable = (...args) => {
			globalThis.__libraryDelete.reads.push(args);
			return globalThis.__libraryDelete.readVariable(...args);
		};`
};
registerHooks({
	resolve(specifier, context, next) {
		if (specifier === "next/cache") return { url: "delete-test:next-cache", shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url === "delete-test:next-cache")
			return {
				format: "module",
				shortCircuit: true,
				source: "export const revalidatePath = (...args) => globalThis.__libraryDelete.revalidated.push(args);"
			};
		for (const [path, source] of Object.entries(MOCKS))
			if (url === new URL(path, src).href) return { format: "module", shortCircuit: true, source };
		return next(url, context);
	}
});

const { deleteVariableAction, checkVariableAction } = await load("features/library/actions.ts");
const { ApiError, parseApiError } = await load("lib/api/errors.ts");

const ETAG = `"library-variable:${AGE1.id}:3"`;
const LINK = {
	id: uuid(130),
	code: "Climb1",
	label: "Climbing height",
	level: "project",
	organization_id: ORG,
	project_id: PROJECT,
	site_id: null
};
const TEMPLATE = { id: uuid(500), name: "Standard Short Form", level: "organization", organization_id: ORG };
/** The 409 the library answers a delete with, read by the shared parser as the action receives it. */
const inUse = details =>
	parseApiError(409, { error: { code: "library_in_use", message: "Server words, never shown.", details } });
const request = (more = {}) => ({
	org: "deca",
	project: "fall-study",
	variable: AGE1.id,
	level: "project",
	etag: ETAG,
	...more
});

function reset({ projectRole = "manager", orgRole = "member" } = {}) {
	api.project = { ...api.project, role: projectRole };
	api.org = { ...api.org, role: orgRole };
	api.deletes.length = 0;
	api.reads.length = 0;
	api.revalidated.length = 0;
	api.deleteVariable = async () => undefined;
	api.readVariable = async () => ({ etag: ETAG, revision: 3 });
}

test("a manager deletes a project variable with the ETag the page read, and the library pages refresh", async () => {
	reset();
	assert.deepEqual(await deleteVariableAction(request()), { status: "deleted" });
	assert.deepEqual(api.deletes, [["project", PROJECT, AGE1.id, ETAG]]);
	assert.deepEqual(api.revalidated, [["/o/deca", "layout"]]);
});

test("an organization owner deletes an Organization variable from either library", async () => {
	reset({ projectRole: null, orgRole: "owner" });
	assert.equal((await deleteVariableAction(request({ level: "organization" }))).status, "deleted");
	assert.deepEqual(api.deletes.at(-1), ["project", PROJECT, AGE1.id, ETAG]);
	assert.equal(
		(await deleteVariableAction(request({ project: undefined, level: "organization" }))).status,
		"deleted"
	);
	assert.deepEqual(api.deletes.at(-1), ["organization", ORG, AGE1.id, ETAG]);
});

test("nothing is sent for a level the person may not change, and the refusal says who may", async () => {
	reset();
	const universal = await deleteVariableAction(request({ level: "universal" }));
	assert.equal(universal.status, "failed");
	assert.match(universal.message, /^Nothing was deleted\. Universal variables are the same for every organization/);
	const organization = await deleteVariableAction(request({ level: "organization" }));
	assert.match(organization.message, /owners and admins/);
	reset({ projectRole: "viewer" });
	const viewer = await deleteVariableAction(request({ level: "site" }));
	assert.match(viewer.message, /^Nothing was deleted\. This project's variables are changed by its managers\.$/);
	reset({ orgRole: "member" });
	const orgPage = await deleteVariableAction(request({ project: undefined, level: "organization" }));
	assert.match(orgPage.message, /owners and admins/);
	assert.equal(api.deletes.length, 0, "no request the API would refuse");
});

test("a malformed or foreign ETag is never sent", async () => {
	reset();
	for (const etag of [`W/${ETAG}`, "*", `"form-draft:${AGE1.id}:3"`]) {
		const result = await deleteVariableAction(request({ etag }));
		assert.equal(result.status, "stale");
	}
	assert.equal(api.deletes.length, 0);
});

test("a variable a template or a rule needs is refused with every one named, and the page is not refreshed", async () => {
	reset();
	api.deleteVariable = async () => {
		throw inUse({ variables: [LINK], templates: [TEMPLATE] });
	};
	assert.deepEqual(await deleteVariableAction(request()), {
		status: "in-use",
		block: { templates: [TEMPLATE], variables: [LINK] }
	});
	assert.deepEqual(api.revalidated, []);
});

test("a refusal whose blockers cannot be read, or name none, still deletes nothing and never offers the delete again", async () => {
	reset();
	for (const details of [
		undefined,
		{ variables: [{ id: "not a uuid" }], templates: [] },
		{ variables: [], templates: [] }
	]) {
		api.deleteVariable = async () => {
			throw inUse(details);
		};
		const result = await deleteVariableAction(request());
		assert.equal(result.status, "failed", JSON.stringify(details));
		assert.equal(result.reload, true, "the dialog offers Reload, not Delete");
		assert.match(
			result.message,
			/^Nothing was deleted\. Other variables or templates still need this variable, but Activity Mapper did not say which\./
		);
	}
	assert.equal(api.reads.length, 0);
	assert.deepEqual(api.revalidated, []);
});

test("a stale page, a missing precondition and a vanished variable each say nothing was deleted, and why", async () => {
	reset();
	for (const [status, code] of [
		[412, "revision_conflict"],
		[428, "precondition_required"]
	]) {
		api.deleteVariable = async () => {
			throw new ApiError(code, "rejected", { status });
		};
		assert.deepEqual(await deleteVariableAction(request()), {
			status: "stale",
			message: "Nothing was deleted. This variable changed since you opened it. Reload to see the latest."
		});
	}
	api.deleteVariable = async () => {
		throw new ApiError("not_found", "rejected", { status: 404 });
	};
	const gone = await deleteVariableAction(request());
	assert.equal(gone.status, "gone");
	assert.match(gone.message, /^Nothing was deleted\. This variable is no longer in the library/);
	api.deleteVariable = async () => {
		throw new ApiError("role_required", "rejected", { status: 403 });
	};
	assert.deepEqual(await deleteVariableAction(request()), {
		status: "failed",
		message: "Nothing was deleted. Your role does not allow this. Ask a project manager."
	});
	assert.equal(api.reads.length, 0, "a refusal is an answer; nothing is read again");
});

test("a delete that was not answered is checked by reading the variable, never by deleting again", async () => {
	reset();
	api.deleteVariable = async () => {
		throw new ApiError("storage_unavailable", "retry");
	};
	api.readVariable = async () => {
		throw new ApiError("not_found", "rejected", { status: 404 });
	};
	assert.deepEqual(await deleteVariableAction(request()), {
		status: "gone",
		message: "Activity Mapper did not confirm the delete, and the variable is no longer in the library."
	});
	assert.equal(api.deletes.length, 1);
	assert.deepEqual(api.reads, [["project", PROJECT, AGE1.id]]);

	api.readVariable = async () => ({ etag: ETAG, revision: 3 });
	const still = await deleteVariableAction(request());
	assert.equal(still.status, "failed");
	assert.match(still.message, /still in the library, so nothing was deleted/);

	api.readVariable = async () => {
		throw new ApiError("storage_unavailable", "retry", { status: 503 });
	};
	const unknown = await deleteVariableAction(request());
	assert.equal(unknown.status, "failed");
	assert.match(unknown.message, /could not confirm the change/);
	assert.doesNotMatch(unknown.message, /Nothing was deleted/);
	assert.equal(api.deletes.length, 3, "one delete per press");
});

test("a server failure on the API's side is not taken for a refusal", async () => {
	reset();
	api.deleteVariable = async () => {
		throw new ApiError("internal", "retry", { status: 500 });
	};
	api.readVariable = async () => {
		throw new ApiError("not_found", "rejected", { status: 404 });
	};
	assert.equal((await deleteVariableAction(request())).status, "gone");
});

test("the check after a lost call reads only, as the page's own reader", async () => {
	reset({ projectRole: "viewer" });
	assert.deepEqual(await checkVariableAction({ org: "deca", project: "fall-study", variable: AGE1.id }), {
		status: "present",
		etag: ETAG,
		revision: 3
	});
	api.readVariable = async () => {
		throw new ApiError("not_found", "rejected", { status: 404 });
	};
	assert.deepEqual(await checkVariableAction({ org: "deca", project: "fall-study", variable: AGE1.id }), {
		status: "gone"
	});
	reset({ projectRole: "observer" });
	const observer = await checkVariableAction({ org: "deca", project: "fall-study", variable: AGE1.id });
	assert.equal(observer.status, "failed");
	assert.equal(api.reads.length, 0, "an observer's check is not sent");
	assert.equal(api.deletes.length, 0);
});
