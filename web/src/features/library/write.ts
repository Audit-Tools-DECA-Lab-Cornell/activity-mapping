import "server-only";

import { z } from "zod";

import { apiClient } from "@/lib/api/client";
import { ApiError, apiRequestError, parseApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

import type { CreateItem } from "./authoring";
import type { LibraryScope } from "./model";
import { type VariableDetail, variableDetailSchema } from "./schema";

/**
 * `deleteProjectLibraryVariable` / `deleteOrgLibraryVariable` (contract "Endpoints"): the variable is deleted only
 * if it is still at `etag`, sent as `If-Match` with no body. 204 is the only success. A refusal throws the shared
 * `ApiError`, whose `libraryBlockers` name what still needs the variable (`library_in_use`); 412 means it changed
 * since it was read, 428 that the ETag was not accepted, and 404 that it is no longer there. No answer at all (a
 * timeout, a lost connection) throws an `ApiError` without a status, which the caller treats as unconfirmed and
 * checks by reading. Existing forms never block a delete. Nothing here retries.
 */
export async function deleteVariable(
	scope: LibraryScope,
	scopeId: string,
	variableId: string,
	etag: string
): Promise<void> {
	const api = await apiClient();
	try {
		const { error, response } =
			scope === "project"
				? await api.DELETE("/v1/projects/{project_id}/library/variables/{variable_id}", {
						params: { path: { project_id: scopeId, variable_id: variableId }, header: { "if-match": etag } }
					})
				: await api.DELETE("/v1/orgs/{org_id}/library/variables/{variable_id}", {
						params: { path: { org_id: scopeId, variable_id: variableId }, header: { "if-match": etag } }
					});
		if (response.status === 204) return;
		if (!response.ok) throw parseApiError(response.status, error, response.headers);
		// Any other success proves nothing either way, so it is not a refusal (no status): the caller reads to check.
		throw new ApiError("unknown", "retry");
	} catch (error) {
		throw apiRequestError(error);
	}
}

type ApiCreateItem = components["schemas"]["VariableCreate"];
type ReplaceBody = components["schemas"]["VariableReplace"];

const createdSchema = z.object({
	variables: z.array(
		z.object({
			client_key: z.string().min(1),
			variable: variableDetailSchema.omit({ etag: true }).extend({ etag: z.string().optional() })
		})
	)
});

export type CreatedVariable = { readonly clientKey: string; readonly variable: VariableDetail };

/**
 * `createProjectLibraryVariables` / `createOrgLibraryVariables` (contract "Endpoints"): one variable, or a parent
 * and its child in one all-or-nothing request, each with its own `client_key`; a rule naming the new parent says
 * `new:parent`. 201 answers the variables in the order sent. No `If-Match`. A refusal throws the shared `ApiError`
 * (`library_code_conflict`, `library_invalid`). An answer that cannot be read, or none at all, throws one without a
 * status: the variables may have been created, so the caller reads the library before saying more. Nothing here
 * retries, and nothing here touches a form.
 */
export async function createVariables(
	scope: LibraryScope,
	scopeId: string,
	items: readonly CreateItem[]
): Promise<CreatedVariable[]> {
	const api = await apiClient();
	const body = { items: items as unknown as ApiCreateItem[] };
	try {
		const { data, error, response } =
			scope === "project"
				? await api.POST("/v1/projects/{project_id}/library/variables", {
						params: { path: { project_id: scopeId } },
						body
					})
				: await api.POST("/v1/orgs/{org_id}/library/variables", {
						params: { path: { org_id: scopeId } },
						body
					});
		if (!response.ok) throw parseApiError(response.status, error, response.headers);
		const parsed = createdSchema.safeParse(data);
		if (response.status !== 201 || !parsed.success) throw new ApiError("unknown", "retry");
		return parsed.data.variables.map(entry => ({
			clientKey: entry.client_key,
			variable: {
				...entry.variable,
				etag: entry.variable.etag ?? `"library-variable:${entry.variable.id}:${entry.variable.revision}"`
			}
		}));
	} catch (error) {
		throw apiRequestError(error);
	}
}

/**
 * `replaceProjectLibraryVariable` / `replaceOrgLibraryVariable`: the whole group, section and settings, if the
 * variable is still at `etag`. 200 answers the saved variable and its new ETag. 412 when it changed since it was
 * read, 428 when the ETag was not accepted, 404 when it is gone; `library_invalid` and
 * `library_dependency_conflict` name what the change would break. No answer at all throws an `ApiError` without a
 * status, and the caller reads the variable to learn whether this save landed.
 */
export async function replaceVariable(
	scope: LibraryScope,
	scopeId: string,
	variableId: string,
	etag: string,
	replacement: Record<string, unknown>
): Promise<VariableDetail> {
	const api = await apiClient();
	const body = replacement as unknown as ReplaceBody;
	try {
		const { data, error, response } =
			scope === "project"
				? await api.PUT("/v1/projects/{project_id}/library/variables/{variable_id}", {
						params: {
							path: { project_id: scopeId, variable_id: variableId },
							header: { "if-match": etag }
						},
						body
					})
				: await api.PUT("/v1/orgs/{org_id}/library/variables/{variable_id}", {
						params: { path: { org_id: scopeId, variable_id: variableId }, header: { "if-match": etag } },
						body
					});
		if (!response.ok) throw parseApiError(response.status, error, response.headers);
		const parsed = variableDetailSchema.safeParse(data);
		if (!parsed.success) throw new ApiError("unknown", "retry");
		return { ...parsed.data, etag: response.headers.get("ETag") ?? parsed.data.etag };
	} catch (error) {
		throw apiRequestError(error);
	}
}
