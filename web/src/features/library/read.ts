import "server-only";

import { cache } from "react";

import { call } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { type Library, librarySchema } from "./schema";

/**
 * The library reads (BE-27): one request per page visit for everything the page lists, as the signed-in
 * person. Cached for the request only. A caller decides who may read before calling: the API refuses the
 * rest, and a page must never send a request it knows will be refused (gates.tsx).
 */

function parsed(data: unknown): Library {
	const result = librarySchema.safeParse(data);
	if (!result.success) throw new ApiError("unknown", "retry");
	return result.data;
}

/** Every variable a project can use: all four levels, and the project's sites. Managers and viewers only. */
export const readProjectLibrary = cache(
	async (projectId: string): Promise<Library> =>
		parsed(
			await call<unknown>(api =>
				api.GET("/v1/projects/{project_id}/library/variables", { params: { path: { project_id: projectId } } })
			)
		)
);

/** Universal and Organization variables. Organization owners and admins only. */
export const readOrgLibrary = cache(
	async (orgId: string): Promise<Library> =>
		parsed(
			await call<unknown>(api =>
				api.GET("/v1/orgs/{org_id}/library/variables", { params: { path: { org_id: orgId } } })
			)
		)
);
