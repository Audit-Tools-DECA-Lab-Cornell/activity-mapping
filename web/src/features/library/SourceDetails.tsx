"use client";

import { type RefObject, useId, useRef, useState } from "react";

import { FactsList } from "@/components/contour/FactsList";
import { Icon } from "@/components/contour/Icon";
import { TextLink } from "@/components/contour/TextLink";
import type { LibrarySource } from "@/lib/forms";
import { clock } from "@/lib/time";
import type { Failure } from "@/lib/workspace/types";

import {
	type LibraryLoad,
	retryHelps,
	SOURCE_CHECKING,
	sourceLevel,
	type SourceState,
	USAGE_CHECKING,
	USAGE_UNCHECKED,
	type UsageReach,
	usageText
} from "./source";

const INLINE_BUTTON =
	"inline font-semibold text-ink underline decoration-1 underline-offset-4 hover:decoration-2 pointer-coarse:py-2";

/** The failure's own words, then "Try again" only when reading again can answer differently. */
function FailureEnd({ failure, onRetry }: { failure: Failure; onRetry: () => void }) {
	return (
		<>
			{` ${failure.message}`}
			{retryHelps(failure) && (
				<>
					{" "}
					<button type="button" className={INLINE_BUTTON} onClick={onRetry}>
						Try again
					</button>
				</>
			)}
		</>
	);
}

/**
 * How many saved forms in this project use a variable, as the editor's one read knows it now: while that read
 * is made again after a save the count waits, and once it failed the count from before is not shown as
 * current. The source line and the library panel's row details say it the same way.
 */
export function UsageLine({
	count,
	load,
	note,
	reach = "project",
	onRetry
}: {
	count: number;
	load: LibraryLoad;
	/** Said after the count, only while the count is current. */
	note?: string;
	/** Whether the count is the project's or only the forms this person can open. */
	reach?: UsageReach;
	onRetry: () => void;
}) {
	return (
		<p className="type-small text-ink-2">
			{load.status === "done" && load.refreshing ? (
				USAGE_CHECKING
			) : load.status === "done" && load.refreshFailure ? (
				<>
					{USAGE_UNCHECKED}
					<FailureEnd failure={load.refreshFailure} onRetry={onRetry} />
				</>
			) : (
				[usageText(count, reach), note].filter(Boolean).join(" ")
			)}
		</p>
	);
}

/**
 * The top of Question settings for a question copied from the library (LIBRARY-UI.md 5.2): "From the
 * Universal library · Age1", the code linking to the variable when this project's library still lists it,
 * "edited in this form" once the copy has changed, and "no longer in the library" when the read no longer
 * lists it. A read that failed is never taken for a deleted variable: the saved words stay, without a link,
 * with why, and a way to try again when that can help. Under it, how many saved forms in this project use
 * the variable (for a viewer, how many of the forms they can open), and the copy's own record. Nothing here
 * changes the stored source.
 */
export function SourceDetails({
	tag,
	state,
	load,
	timeZone,
	editable,
	seesDrafts,
	groupRef,
	onRetry
}: {
	tag: LibrarySource;
	state: SourceState;
	load: LibraryLoad;
	/** The project's timezone, for the copy date. */
	timeZone: string;
	/** This page can change the copy: a draft opened by a manager. */
	editable: boolean;
	/** The person reads every saved version, drafts included, so the count is the whole project's. */
	seesDrafts: boolean;
	/** For focus to come here once a question is saved to the library, when its button gives way to this line. */
	groupRef?: RefObject<HTMLDivElement | null>;
	onRetry: () => void;
}) {
	const id = useId();
	const ownRef = useRef<HTMLDivElement>(null);
	const group = groupRef ?? ownRef;
	const [open, setOpen] = useState(false);
	const sites = load.status === "done" ? load.library.sites : [];
	const level = sourceLevel(tag, state, sites);
	const copied = clock(timeZone).day(tag.copiedAt);
	const found = state.kind === "found" ? state.entry : null;

	function retry() {
		onRetry();
		// Try again gives way to "Checking…", so focus stays in the source line rather than leave the page.
		group.current?.focus({ preventScroll: true });
	}

	return (
		<div
			ref={group}
			role="group"
			aria-label="Library source"
			tabIndex={-1}
			className="flex flex-col gap-1.5 outline-none"
			aria-busy={state.kind === "checking"}>
			{/* What the read says arrives after the line is shown: a link, a failure, a count. */}
			<div aria-live="polite" className="flex flex-col gap-1.5">
				<p className="type-small wrap-anywhere text-ink-2">
					{`From the ${level} library · `}
					{state.kind === "found" ? (
						<TextLink tone="ink" href={state.href} className="type-mono-data">
							{tag.code}
							<span className="sr-only">, open it in the library</span>
						</TextLink>
					) : (
						<span className="type-mono-data">{tag.code}</span>
					)}
					{tag.edited && " · edited in this form"}
					{state.kind === "gone" && " · no longer in the library"}
				</p>
				{state.kind === "checking" && <p className="type-small text-ink-2">{SOURCE_CHECKING}</p>}
				{state.kind === "unchecked" && (
					<p className="type-small text-ink-2">
						{"Couldn't check the library, so this copy is not linked to its variable."}
						<FailureEnd failure={state.failure} onRetry={retry} />
					</p>
				)}
				{found && (
					<UsageLine
						count={found.used_in_forms}
						load={load}
						reach={seesDrafts ? "project" : "open"}
						note={
							!seesDrafts
								? undefined
								: editable
									? "Saved forms only; edits here count once saved."
									: "Saved forms only."
						}
						onRetry={retry}
					/>
				)}
			</div>
			<div>
				<button
					type="button"
					aria-expanded={open}
					aria-controls={`${id}-record`}
					onClick={() => setOpen(current => !current)}
					className="-ml-1 inline-flex min-h-11 items-center gap-1 rounded-input px-1 type-small text-ink-2 hover:text-ink">
					<Icon name={open ? "chevron-down" : "chevron-right"} size={16} />
					About this copy
				</button>
				<div id={`${id}-record`} hidden={!open} className="pt-1">
					{open && (
						<FactsList
							labelWidth="max-content"
							className="[&_dd]:[overflow-wrap:anywhere]"
							items={[
								{ label: "Level", value: level },
								{ label: "Code", value: tag.code, mono: true },
								{
									label: "Copied",
									value: copied
										? `${copied}, revision ${tag.copiedRevision}`
										: `Revision ${tag.copiedRevision}`
								},
								{ label: "Edited in this form", value: tag.edited ? "Yes" : "No" },
								{ label: "In the library now", value: libraryNow(tag, state) }
							]}
						/>
					)}
				</div>
			</div>
		</div>
	);
}

function libraryNow(tag: LibrarySource, state: SourceState): string {
	switch (state.kind) {
		case "checking":
			return "Checking…";
		case "unchecked":
			return "Couldn't check";
		case "gone":
			return "No longer in this project's library";
		case "found": {
			const { revision } = state.entry.variable;
			return revision === tag.copiedRevision
				? `Revision ${revision}, as copied`
				: `Revision ${revision}. Changes in the library do not change this copy.`;
		}
	}
}
