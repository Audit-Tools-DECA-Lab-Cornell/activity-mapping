import "server-only";

import { apiClient } from "@/lib/api/client";
import { ApiError, apiRequestError, parseApiError } from "@/lib/api/errors";

import type { LibraryScope } from "./model";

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
