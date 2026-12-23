import "server-only";

import { cache } from "react";
import type { z } from "zod";

import { call } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import {
	type Library,
	librarySchema,
	usageSchema,
	type VariableDetail,
	variableDetailSchema,
	type VariableUsage
} from "./schema";

/**
 * The library reads (BE-27, BE-29): one request per page visit for everything the page lists, as the signed-in
 * person. Cached for the request only. A caller decides who may read before calling: the API refuses the
 * rest, and a page must never send a request it knows will be refused (gates.tsx).
 */

function parsed<T>(schema: z.ZodType<T>, data: unknown): T {
	const result = schema.safeParse(data);
	if (!result.success) throw new ApiError("unknown", "retry");
	return result.data;
}

/** Every variable a project can use: all four levels, and the project's sites. Managers and viewers only. */
export const readProjectLibrary = cache(
	async (projectId: string): Promise<Library> =>
		parsed(
			librarySchema,
			await call<unknown>(api =>
				api.GET("/v1/projects/{project_id}/library/variables", { params: { path: { project_id: projectId } } })
			)
		)
);

/** Universal and Organization variables. Organization owners and admins only. */
export const readOrgLibrary = cache(
	async (orgId: string): Promise<Library> =>
		parsed(
			librarySchema,
			await call<unknown>(api =>
				api.GET("/v1/orgs/{org_id}/library/variables", { params: { path: { org_id: orgId } } })
			)
		)
);

/**
 * One variable the project can use, with the revision a change must name. 404 when the project cannot see it:
 * deleted, or another project's.
 */
export const readProjectVariable = cache(
	async (projectId: string, variableId: string): Promise<VariableDetail> =>
		parsed(
			variableDetailSchema,
			await call<unknown>(api =>
				api.GET("/v1/projects/{project_id}/library/variables/{variable_id}", {
					params: { path: { project_id: projectId, variable_id: variableId } }
				})
			)
		)
);

/** One Universal or Organization variable. 404 for a project's or a site's variable, which this page cannot see. */
export const readOrgVariable = cache(
	async (orgId: string, variableId: string): Promise<VariableDetail> =>
		parsed(
			variableDetailSchema,
			await call<unknown>(api =>
				api.GET("/v1/orgs/{org_id}/library/variables/{variable_id}", {
					params: { path: { org_id: orgId, variable_id: variableId } }
				})
			)
		)
);

/** Where a variable is used in this project, among the forms and variables the person can open. */
export const readProjectVariableUsage = cache(
	async (projectId: string, variableId: string): Promise<VariableUsage> =>
		parsed(
			usageSchema,
			await call<unknown>(api =>
				api.GET("/v1/projects/{project_id}/library/variables/{variable_id}/usage", {
					params: { path: { project_id: projectId, variable_id: variableId } }
				})
			)
		)
);

/** Where a variable is used across the organization; only Universal and Organization variables are named. */
export const readOrgVariableUsage = cache(
	async (orgId: string, variableId: string): Promise<VariableUsage> =>
		parsed(
			usageSchema,
			await call<unknown>(api =>
				api.GET("/v1/orgs/{org_id}/library/variables/{variable_id}/usage", {
					params: { path: { org_id: orgId, variable_id: variableId } }
				})
			)
		)
);
