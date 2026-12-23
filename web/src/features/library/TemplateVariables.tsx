"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { IconButton } from "@/components/contour/IconButton";
import { Mono } from "@/components/contour/Mono";
import { TextLink } from "@/components/contour/TextLink";
import { cx } from "@/lib/cx";

import { formatLabel, levelLabel } from "./model";
import { parentsOf } from "./pick";
import type { LibrarySite, LibraryVariable } from "./schema";
import { type LibraryPlace, variablePageHref } from "./variable";

export type TemplateListEditing = {
	/** Moves the variable to `target`; a sentence when the move is refused (6.2, C3), null when done. */
	readonly onMove: (id: string, target: number) => string | null;
	/** Takes the variable out of the template; a sentence when refused, null when done. */
	readonly onRemove: (id: string) => string | null;
	/** What stops the list being saved, by the variable's position. */
	readonly problems?: ReadonlyMap<number, readonly string[]>;
};

/**
 * A template's variables in its order (6.1, 6.2): position, name linking to the variable's page, code, answer
 * format, Form section and level. The editor adds Move up, Move down and Remove to each row; a move or a removal
 * the rules refuse is said in the list's status line, with the question list's own sentence, and nothing moves.
 * The first row has no Move up and the last no Move down, rather than a button that does nothing.
 */
export function TemplateVariables({
	place,
	ids,
	byId,
	sites,
	editing
}: {
	place: LibraryPlace;
	ids: readonly string[];
	byId: ReadonlyMap<string, LibraryVariable>;
	sites: readonly LibrarySite[];
	editing?: TemplateListEditing;
}) {
	const listRef = useRef<HTMLOListElement>(null);
	const [message, setMessage] = useState("");
	// After a move or a removal the row's controls are rendered again: focus goes back to the same control of the
	// moved row, or to the next row once the row is gone, so a keyboard user keeps their place.
	const pendingFocus = useRef<{ id: string; control: string } | null>(null);
	useLayoutEffect(() => {
		const wanted = pendingFocus.current;
		if (!wanted) return;
		pendingFocus.current = null;
		const row = listRef.current?.querySelector<HTMLElement>(`[data-template-row="${wanted.id}"]`);
		const target =
			row?.querySelector<HTMLElement>(`[data-control="${wanted.control}"]`) ??
			row?.querySelector<HTMLElement>("[data-control]") ??
			row?.querySelector<HTMLElement>("a");
		target?.focus();
	});

	function nameOf(id: string): string {
		return byId.get(id)?.code ?? "This variable";
	}

	function move(id: string, target: number, control: string) {
		if (!editing) return;
		const problem = editing.onMove(id, target);
		if (problem) {
			setMessage(problem);
			return;
		}
		setMessage(`${nameOf(id)} moved to position ${target + 1}.`);
		// At the edge the button pressed is gone: the other one takes focus.
		const edge = target === 0 ? "down" : target === ids.length - 1 ? "up" : control;
		pendingFocus.current = { id, control: edge };
	}

	function remove(id: string) {
		if (!editing) return;
		const index = ids.indexOf(id);
		const next = ids[index + 1] ?? ids[index - 1];
		const problem = editing.onRemove(id);
		if (problem) {
			setMessage(problem);
			return;
		}
		setMessage(`${nameOf(id)} removed from the template.`);
		if (next) pendingFocus.current = { id: next, control: "remove" };
	}

	return (
		<>
			<ol ref={listRef} aria-label="Variables in this template, in order" className="divide-y divide-rule">
				{ids.map((id, index) => {
					const variable = byId.get(id);
					const problems = editing?.problems?.get(index) ?? [];
					const needs = variable
						? parentsOf(variable)
								.map(parent => byId.get(parent)?.code)
								.filter((code): code is string => code !== undefined)
						: [];
					return (
						<li
							key={id}
							data-template-row={id}
							className={cx(
								"flex flex-col gap-2 px-island-pad py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4",
								problems.length > 0 && "bg-attention-soft"
							)}>
							<div className="grid min-w-0 grid-cols-[2rem_minmax(0,1fr)] items-baseline gap-2">
								<span className="type-mono-data text-ink-2">{index + 1}</span>
								{variable ? (
									<div className="flex min-w-0 flex-col gap-1">
										<p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
											<TextLink tone="ink" href={variablePageHref(place, id)}>
												{variable.settings.label}
											</TextLink>
											<Mono className="text-ink-2">{variable.code}</Mono>
										</p>
										<p className="type-small text-ink-2">
											{formatLabel(variable.settings.kind)} · {variable.section} section ·{" "}
											{levelLabel(variable, sites)}
										</p>
										{needs.length > 0 && (
											<p className="type-small text-ink-2">
												{`Its display rule or answer options use ${needs.join(" and ")}.`}
											</p>
										)}
										{problems.map(problem => (
											<p key={problem} className="type-small font-semibold text-attention">
												{problem}
											</p>
										))}
									</div>
								) : (
									<div className="flex min-w-0 flex-col gap-1">
										<p className="type-body text-ink">A variable this library no longer lists</p>
										<p className="type-small text-ink-2">
											It may have been deleted, or you can no longer open it.
										</p>
										{problems.map(problem => (
											<p key={problem} className="type-small font-semibold text-attention">
												{problem}
											</p>
										))}
									</div>
								)}
							</div>
							{editing && (
								<div className="flex shrink-0 justify-end gap-1">
									{index > 0 && (
										<IconButton
											data-control="up"
											icon="arrow-up"
											label={`Move ${nameOf(id)} up`}
											onClick={() => move(id, index - 1, "up")}
										/>
									)}
									{index < ids.length - 1 && (
										<IconButton
											data-control="down"
											icon="arrow-down"
											label={`Move ${nameOf(id)} down`}
											onClick={() => move(id, index + 1, "down")}
										/>
									)}
									<IconButton
										data-control="remove"
										icon="x"
										label={`Remove ${nameOf(id)} from the template`}
										onClick={() => remove(id)}
									/>
								</div>
							)}
						</li>
					);
				})}
			</ol>
			{editing && (
				<p role="status" className={cx("px-island-pad type-small text-ink", message ? "py-3" : "sr-only")}>
					{message}
				</p>
			)}
		</>
	);
}
