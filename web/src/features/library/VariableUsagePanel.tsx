"use client";

import { useId } from "react";

import { Button } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { Note } from "@/components/contour/Note";
import { StateBadge } from "@/components/contour/StateBadge";
import { TextLink } from "@/components/contour/TextLink";
import type { Result } from "@/lib/workspace/types";

import { levelLabel } from "./model";
import type { Level, Library, VariableUsage } from "./schema";
import { type UsageReach, type UsageScope, usageText } from "./source";

/**
 * The variable page's Usage column (LIBRARY-UI.md 4.3): the saved forms that copy this variable, each once with
 * its versions beneath it, then the variables whose display rule or answers need it. Only what the person can
 * open is listed, so an empty list never means the variable can be deleted; the delete itself decides. Form
 * templates are not listed until they exist (DB-24).
 */

export type VariableUsagePanelProps = {
	usage: Result<VariableUsage>;
	/** "open" for a project viewer, who sees only the forms they can open. */
	reach: UsageReach;
	scope: UsageScope;
	/** The variable's own level: the organization's page lists no project's variables. */
	level: Level;
	/** The library on screen, to name each dependent's level and link the ones it lists. */
	library: Library;
	/** A variable's page in this library. */
	variableHref: (id: string) => string;
	/** Reads where it is used again; the page owns the read. */
	onRetry: () => void;
	retrying: boolean;
};

function versionHref(form: VariableUsage["forms"][number], versionCode: string): string {
	return `/o/${encodeURIComponent(form.organization_slug)}/p/${encodeURIComponent(form.project_code)}/forms/versions/${encodeURIComponent(versionCode)}`;
}

export function VariableUsagePanel({
	usage,
	reach,
	scope,
	level,
	library,
	variableHref,
	onRetry,
	retrying
}: VariableUsagePanelProps) {
	const dependentsId = useId();
	if (!usage.ok)
		return (
			<Island title="Where it is used" headingLevel={2}>
				<Note tone="attention" live="polite" title="Couldn't check where this variable is used.">
					{usage.failure.message}
				</Note>
				<div className="mt-4">
					<Button variant="ink" icon="refresh-cw" busy={retrying} busyLabel="Checking" onClick={onRetry}>
						Try again
					</Button>
				</div>
			</Island>
		);
	const { forms, dependent_variables: dependents } = usage.data;
	const listed = new Set(library.variables.map(({ variable }) => variable.id.toLowerCase()));
	const place = scope === "organization" ? "this organization" : "this project";
	return (
		<Island title="Where it is used" headingLevel={2}>
			<div className="flex min-w-0 flex-col gap-6">
				<p className="type-body text-ink">{usageText(usage.data.used_in_forms, reach, scope)}</p>
				{forms.length > 0 && (
					<ul className="flex min-w-0 flex-col gap-4" aria-label="Forms">
						{forms.map(form => (
							<li
								key={form.form_id}
								className="flex min-w-0 flex-col gap-2 border-t border-rule pt-4 first:border-t-0 first:pt-0">
								<p className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
									<span className="type-body font-semibold text-ink">{form.name}</span>
									<span className="type-mono-data text-ink-2 [overflow-wrap:anywhere]">
										{form.form_code}
									</span>
								</p>
								{form.versions.length > 0 && (
									<ul
										className="flex min-w-0 flex-col gap-1.5"
										aria-label={`Versions of ${form.name}`}>
										{form.versions.map(version => (
											<li
												key={version.version_id}
												className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
												<TextLink
													tone="ink"
													href={versionHref(form, version.version_code)}
													className="type-mono-data [overflow-wrap:anywhere]">
													{version.version_code}
												</TextLink>
												<StateBadge kind="form" state={version.state} size="sm" />
												{version.title && (
													<span className="min-w-0 type-small text-ink-2">
														{version.title}
													</span>
												)}
											</li>
										))}
									</ul>
								)}
							</li>
						))}
					</ul>
				)}
				<section
					aria-labelledby={dependentsId}
					className="flex min-w-0 flex-col gap-2 border-t border-rule pt-4">
					<h3 id={dependentsId} className="type-small font-semibold text-ink">
						Variables that use it
					</h3>
					{dependents.length === 0 ? (
						<p className="type-small text-ink-2">
							No variable in {place} uses it.
							{scope === "organization" && level === "organization"
								? " Variables in projects are not listed here."
								: ""}
						</p>
					) : (
						<ul className="flex min-w-0 flex-col gap-1.5">
							{dependents.map(link => {
								const words = `${link.code} · ${link.label} · ${levelLabel(link, library.sites)}`;
								return (
									<li key={link.id} className="min-w-0 type-small text-ink [overflow-wrap:anywhere]">
										{listed.has(link.id.toLowerCase()) ? (
											<TextLink tone="ink" href={variableHref(link.id)}>
												{words}
											</TextLink>
										) : (
											words
										)}
									</li>
								);
							})}
						</ul>
					)}
				</section>
			</div>
		</Island>
	);
}
