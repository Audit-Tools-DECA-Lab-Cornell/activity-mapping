import "server-only";

import { cache } from "react";

import { apiClient, call } from "@/lib/api/client";
import { ApiError, apiRequestError, parseApiError } from "@/lib/api/errors";

import type { LibraryScope } from "./model";
import {
	type Library,
	librarySchema,
	type VariableDetail,
	variableDetailSchema,
	type VariableUsage,
	variableUsageSchema
} from "./schema";
import { type TemplateDetail, templateDetailSchema, templateListSchema, type TemplateSummary } from "./template";

/**
 * The library reads (BE-27): one request per page visit for everything the page lists, as the signed-in
 * person. Cached for the request only. A caller decides who may read before calling: the API refuses the
 * rest, and a page must never send a request it knows will be refused (gates.tsx).
 */

function parsedWith<T>(schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } }) {
	return (data: unknown): T => {
		const result = schema.safeParse(data);
		if (!result.success) throw new ApiError("unknown", "retry");
		return result.data;
	};
}

const parsed = parsedWith<Library>(librarySchema);
const parsedUsage = parsedWith<VariableUsage>(variableUsageSchema);
const parsedDetail = parsedWith<VariableDetail>(variableDetailSchema);
const parsedTemplates = parsedWith<TemplateSummary[]>(templateListSchema);
const parsedTemplate = parsedWith<TemplateDetail>(templateDetailSchema);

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

/** The scope's whole library: the project's or the organization's. */
export function readLibrary(scope: LibraryScope, scopeId: string): Promise<Library> {
	return scope === "project" ? readProjectLibrary(scopeId) : readOrgLibrary(scopeId);
}

/**
 * One variable and its strong ETag, which a delete or a save sends back as `If-Match` (contract "Endpoints").
 * The `ETag` header is the authority; the body's copy is used only when a proxy dropped the header.
 */
export const readVariable = cache(
	async (scope: LibraryScope, scopeId: string, variableId: string): Promise<VariableDetail> => {
		const api = await apiClient();
		try {
			const { data, error, response } =
				scope === "project"
					? await api.GET("/v1/projects/{project_id}/library/variables/{variable_id}", {
							params: { path: { project_id: scopeId, variable_id: variableId } }
						})
					: await api.GET("/v1/orgs/{org_id}/library/variables/{variable_id}", {
							params: { path: { org_id: scopeId, variable_id: variableId } }
						});
			if (!response.ok || data === undefined) throw parseApiError(response.status, error, response.headers);
			const detail = parsedDetail(data);
			return { ...detail, etag: response.headers.get("ETag") ?? detail.etag };
		} catch (error) {
			throw apiRequestError(error);
		}
	}
);

/** Where the variable is used, as the caller may see it, and whether the caller may change it. */
export const readVariableUsage = cache(
	async (scope: LibraryScope, scopeId: string, variableId: string): Promise<VariableUsage> =>
		parsedUsage(
			await call<unknown>(api =>
				scope === "project"
					? api.GET("/v1/projects/{project_id}/library/variables/{variable_id}/usage", {
							params: { path: { project_id: scopeId, variable_id: variableId } }
						})
					: api.GET("/v1/orgs/{org_id}/library/variables/{variable_id}/usage", {
							params: { path: { org_id: scopeId, variable_id: variableId } }
						})
			)
		)
);

/* ── Form templates (BE-30) ───────────────────────────────────────────────── */

/**
 * Every form template the caller can see from this scope: Universal ones and the organization's (contract
 * "Templates"). Project managers and viewers read a project's; organization owners and admins, the organization's.
 */
export const readTemplates = cache(
	async (scope: LibraryScope, scopeId: string): Promise<TemplateSummary[]> =>
		parsedTemplates(
			await call<unknown>(api =>
				scope === "project"
					? api.GET("/v1/projects/{project_id}/library/templates", {
							params: { path: { project_id: scopeId } }
						})
					: api.GET("/v1/orgs/{org_id}/library/templates", { params: { path: { org_id: scopeId } } })
			)
		)
);

/**
 * One template with its ordered variable references and its strong ETag, which a save or a delete sends back as
 * `If-Match`. The `ETag` header is the authority; the body's copy is used only when a proxy dropped the header.
 */
export const readTemplate = cache(
	async (scope: LibraryScope, scopeId: string, templateId: string): Promise<TemplateDetail> => {
		const api = await apiClient();
		try {
			const { data, error, response } =
				scope === "project"
					? await api.GET("/v1/projects/{project_id}/library/templates/{template_id}", {
							params: { path: { project_id: scopeId, template_id: templateId } }
						})
					: await api.GET("/v1/orgs/{org_id}/library/templates/{template_id}", {
							params: { path: { org_id: scopeId, template_id: templateId } }
						});
			if (!response.ok || data === undefined) throw parseApiError(response.status, error, response.headers);
			const detail = parsedTemplate(data);
			return { ...detail, etag: response.headers.get("ETag") ?? detail.etag };
		} catch (error) {
			throw apiRequestError(error);
		}
	}
);
