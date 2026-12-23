"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { Mono } from "@/components/contour/Mono";
import { questionNumber } from "@/features/forms/model";
import type { RawDefinition } from "@/features/forms/raw";
import { type Added, LibraryPanel, usePickerState } from "@/features/library/LibraryPanel";
import { type LibraryLoad, sourceState } from "@/features/library/source";
import { SourceDetails } from "@/features/library/SourceDetails";
import { cx } from "@/lib/cx";
import { useMediaQuery } from "@/lib/useMediaQuery";

import { SPECIMEN_LIBRARY, SPECIMEN_TAGS, specimenDraft } from "./specimens";

export type SpecimenRead = "done" | "failed" | "loading";

/** The made-up draft stands for one built on this page, so the editor would offer to remove any question. */
const ADDED_HERE = () => true;

const FAILED: LibraryLoad = {
	status: "failed",
	failure: { code: "unknown", kind: "retry", message: "Activity Mapper could not be reached. Nothing was changed." }
};

/** How long the made-up read again takes to answer, so its loading state can be seen. */
const READ_AGAIN_MS = 600;

function firstLoad(read: SpecimenRead): LibraryLoad {
	if (read === "failed") return FAILED;
	if (read === "loading") return { status: "loading" };
	return { status: "done", library: SPECIMEN_LIBRARY };
}

/**
 * The draft editor's library parts on made-up rows: the question list with "Add from library" beside the
 * panel (from 1024 px) or under its sheet, laid out as the editor lays them out, and the source line in each
 * of its states. Adding changes only this page's copy of the made-up draft.
 */
export function LibraryPanelSpecimen({ read }: { read: SpecimenRead }) {
	const [raw, setRaw] = useState<RawDefinition>(specimenDraft);
	const [chosen, setChosen] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	const [load, setLoad] = useState<LibraryLoad>(() => firstLoad(read));
	const picker = usePickerState();
	const wide = useMediaQuery("(min-width: 64rem)");
	const panelId = useId();
	const opener = useRef<HTMLButtonElement>(null);
	const returnFocus = useRef(false);
	useEffect(() => {
		if (open || !returnFocus.current) return;
		returnFocus.current = false;
		opener.current?.focus();
	}, [open]);
	useEffect(() => {
		if (load.status !== "loading" || read === "loading") return;
		const timer = window.setTimeout(() => setLoad({ status: "done", library: SPECIMEN_LIBRARY }), READ_AGAIN_MS);
		return () => window.clearTimeout(timer);
	}, [load, read]);
	const beside = open && wide;
	const selected = raw.questions.find(question => question.id === chosen) ?? raw.questions[0];

	function close() {
		returnFocus.current = wide;
		setOpen(false);
	}

	function add(added: Added) {
		setRaw(added.raw);
		setChosen(added.questions[0]?.id ?? null);
		close();
	}

	const panel = (mode: "inline" | "sheet") => (
		<LibraryPanel
			id={panelId}
			mode={mode}
			open={open}
			picker={picker}
			load={load}
			raw={raw}
			removable={ADDED_HERE}
			// Try again reads the made-up library again: loading for a moment, then the rows.
			onRetry={() => setLoad({ status: "loading" })}
			onAdd={add}
			onClose={close}
			returnFocus={opener}
		/>
	);

	return (
		<div className="flex flex-col gap-8">
			<div className="grid items-start gap-6 lg:grid-cols-2 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.15fr)_minmax(0,0.95fr)]">
				<Island title="Questions" meta={`${raw.questions.length} questions`} flush>
					<ul aria-label="Questions in this version" className="divide-y divide-rule">
						{raw.questions.map((question, index) => (
							<li key={question.id}>
								<button
									type="button"
									aria-current={question.id === selected?.id || undefined}
									onClick={() => setChosen(question.id)}
									className={cx(
										"flex min-h-11 w-full items-baseline gap-3 px-5 py-3 text-left hover:bg-well",
										question.id === selected?.id && "bg-well selected-bar"
									)}>
									<Mono className="text-ink-2">{questionNumber(index)}</Mono>
									<span className="min-w-0 text-ink">{question.label}</span>
								</button>
							</li>
						))}
					</ul>
					<div className="flex flex-wrap gap-3 border-t border-rule px-5 py-4">
						<Button
							ref={opener}
							variant="outline"
							icon="book-open"
							aria-expanded={open}
							aria-controls={open ? panelId : undefined}
							onClick={() => {
								picker.reset();
								setOpen(true);
							}}>
							Add from library
						</Button>
					</div>
				</Island>
				{beside ? (
					panel("inline")
				) : (
					<>
						<Island title="Question settings" divided={false}>
							{selected?.librarySource ? (
								<SourceDetails
									tag={selected.librarySource}
									state={sourceState(selected.librarySource, load, "specimen", "specimen")}
									load={load}
									timeZone="America/New_York"
									editable
									seesDrafts
									onRetry={() => undefined}
								/>
							) : (
								<p className="type-body text-ink-2">This question was not copied from the library.</p>
							)}
						</Island>
						<section aria-label="Collector view" className="lg:col-span-2 xl:col-span-1">
							<p className="type-small text-ink-2">The collector view stands here in the editor.</p>
						</section>
					</>
				)}
			</div>
			{!wide && panel("sheet")}

			<Island title="Source line states" divided={false}>
				<div className="flex flex-col gap-6">
					{(
						[
							["Found, linked", SPECIMEN_TAGS.found, load],
							["Edited in this form", SPECIMEN_TAGS.edited, load],
							["A site's variable", SPECIMEN_TAGS.site, load],
							["No longer in the library", SPECIMEN_TAGS.gone, load],
							["The read failed", SPECIMEN_TAGS.found, FAILED],
							[
								"Counts being read again",
								SPECIMEN_TAGS.found,
								{ status: "done", library: SPECIMEN_LIBRARY, refreshing: true }
							],
							[
								"Counts could not be read again",
								SPECIMEN_TAGS.found,
								{
									status: "done",
									library: SPECIMEN_LIBRARY,
									refreshFailure: FAILED.status === "failed" ? FAILED.failure : undefined
								}
							],
							["The library still being read", SPECIMEN_TAGS.found, { status: "loading" }],
							["Read by a viewer on a published version", SPECIMEN_TAGS.found, load, "viewer"]
						] as const
					).map(([title, tag, state, who]) => (
						<div key={title} className="flex flex-col gap-2">
							<h3 className="type-mono-label text-ink-2">{title}</h3>
							<SourceDetails
								tag={tag}
								state={sourceState(tag, state as LibraryLoad, "specimen", "specimen")}
								load={state as LibraryLoad}
								timeZone="America/New_York"
								editable={who !== "viewer"}
								seesDrafts={who !== "viewer"}
								onRetry={() => undefined}
							/>
						</div>
					))}
				</div>
			</Island>
		</div>
	);
}
