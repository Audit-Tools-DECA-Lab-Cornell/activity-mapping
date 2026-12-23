"use client";

import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useId, useMemo, useState, useTransition } from "react";

import { Button } from "@/components/contour/Button";
import { Field } from "@/components/contour/Field";
import { Island } from "@/components/contour/Island";
import { Note } from "@/components/contour/Note";
import { PageHeader } from "@/components/contour/PageHeader";
import { ScreenState } from "@/components/contour/ScreenState";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import { NotAvailable } from "@/components/shell/NotAvailable";
import { PRODUCT_NAME } from "@/lib/brand";
import { formatCount, isRoundType, ROUND_TYPES, roundLabel } from "@/lib/labels";
import { clock } from "@/lib/time";
import type { RoundType } from "@/lib/workspace/types";

import { CountBars } from "./CountBars";
import {
	buildReport,
	dayRangeIsBackwards,
	parseDayKey,
	type PlayOptions,
	type ReportGroup,
	type ReportRow,
	summarySentence,
	type ZoneChoice
} from "./model";

export type ReportsScreenProps = {
	projectName: string;
	timeZone: string;
	/** When the page read its data (an ISO time). */
	loadedAt: string;
	sites: readonly { siteId: string; code: string; name: string }[];
	/** The site and round the counts are for ("" for all). */
	site: string;
	round: RoundType | "";
	/** The days the counts are for, as day keys ("2026-10-07") or "". */
	from: string;
	to: string;
	/** Activity Mapper's counts of every match, by zone, map version and round. */
	groups: readonly ReportGroup[];
	/** Every matching observation. */
	total: number;
	/** The newest matching observations (500 at most), which observers, days and play types are counted from. */
	rows: readonly ReportRow[];
	zones: readonly ZoneChoice[];
	playOptions: PlayOptions;
	/** Form versions whose definition could not be read. */
	unreadableForms: number;
};

/*
 * Printing: only the sheet prints, on A4 with 12 mm margins, in Day colours and without ledges. Everything
 * that does not hold the sheet is hidden, the sheet's ancestors drop their padding, and the sheet scales so
 * a report fits a page or two. The rule lives here, beside the one page that prints.
 */
const PRINT_CSS = `
@page { size: A4; margin: 12mm; }
@media print {
	:root { color-scheme: light !important; }
	html, body { background: white !important; }
	body :not(:has([data-report-sheet])):not([data-report-sheet]):not([data-report-sheet] *) { display: none !important; }
	body :has([data-report-sheet]) {
		margin: 0 !important; padding: 0 !important; gap: 0 !important; border: 0 !important;
		max-width: none !important; min-height: 0 !important; box-shadow: none !important; background: transparent !important;
	}
	[data-report-sheet] {
		max-width: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important;
		box-shadow: none !important; border-radius: 0 !important; zoom: 0.8;
		print-color-adjust: exact; -webkit-print-color-adjust: exact;
	}
	[data-report-sheet] * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
	[data-report-sheet] [data-print-avoid] { break-inside: avoid; }
}
`;

/** The page's address with these filters: only the ones that are set. */
function addressWith(pathname: string, filters: { site: string; round: string; from: string; to: string }): string {
	const query = new URLSearchParams();
	for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
	const text = query.toString();
	return text ? `${pathname}?${text}` : pathname;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section data-print-avoid className="min-w-0">
			<h3 className="type-mono-label text-ink-2">{title}</h3>
			<div className="mt-3">{children}</div>
		</section>
	);
}

/**
 * Reports: a summary of the observations Activity Mapper holds, in one sentence and bars by zone, round, play
 * type, observer and day, that can be printed. Site, round and days are applied by Activity Mapper. Zones and
 * rounds count every match; observers, days and play types are counted from the newest 500, and the report
 * says so when more match.
 */
export function ReportsScreen({
	projectName,
	timeZone,
	loadedAt,
	sites,
	site,
	round,
	from: initialFrom,
	to: initialTo,
	groups,
	total,
	rows,
	zones,
	playOptions,
	unreadableForms
}: ReportsScreenProps) {
	const ids = useId();
	const router = useRouter();
	const pathname = usePathname();
	const [pending, startTransition] = useTransition();
	const [from, setFrom] = useState(initialFrom);
	const [to, setTo] = useState(initialTo);
	const [dateRange, setDateRange] = useState<"all" | "custom">(initialFrom || initialTo ? "custom" : "all");
	const projectClock = useMemo(() => clock(timeZone), [timeZone]);

	const fromKey = parseDayKey(from);
	const toKey = parseDayKey(to);
	const backwards = dayRangeIsBackwards(fromKey, toKey);
	const report = useMemo(
		() => buildReport({ groups, total, rows, zones, sites, playOptions, clock: projectClock }),
		[groups, total, rows, zones, sites, playOptions, projectClock]
	);
	const filtered = Boolean(site || round || from || to);
	const siteName = sites.find(entry => entry.code === site)?.name;

	/** Every filter changes what Activity Mapper counts, so the page asks again; the address can be shared. */
	function choose(next: { site: string; round: string; from: string; to: string }) {
		startTransition(() => {
			router.replace(addressWith(pathname, next), { scroll: false });
		});
	}

	/** A day is applied once it is a whole date; the field keeps what is typed meanwhile. */
	function chooseDays(next: { from: string; to: string }) {
		setFrom(next.from);
		setTo(next.to);
		const complete = (value: string) => value === "" || parseDayKey(value) !== null;
		if (complete(next.from) && complete(next.to)) choose({ site, round, ...next });
	}

	function clear() {
		setFrom("");
		setTo("");
		setDateRange("all");
		startTransition(() => router.replace(pathname, { scroll: false }));
	}

	function chooseDateRange(value: string) {
		if (value === "all") {
			setDateRange("all");
			setFrom("");
			setTo("");
			choose({ site, round, from: "", to: "" });
		} else if (value === "custom") {
			setDateRange("custom");
		}
	}

	// The sheet names the days its counts are for (the ones applied), never days still being typed or loaded.
	const appliedFrom = parseDayKey(initialFrom);
	const appliedTo = parseDayKey(initialTo);
	const scope = [
		siteName ?? "All sites",
		round ? roundLabel(round) : "All rounds",
		appliedFrom && appliedTo
			? `${projectClock.keyLabel(appliedFrom)} to ${projectClock.keyLabel(appliedTo)}`
			: appliedFrom
				? `From ${projectClock.keyLabel(appliedFrom)}`
				: appliedTo
					? `Until ${projectClock.keyLabel(appliedTo)}`
					: "All days"
	].join(" · ");

	const nothingToCount = total === 0 && !filtered;

	return (
		<div className="flex flex-col gap-6">
			<style>{PRINT_CSS}</style>
			<PageHeader
				title="Reports"
				lead={`Counts of the observations ${PRODUCT_NAME} holds, ready to print.`}
				actions={
					<Button
						variant="primary"
						icon="printer"
						disabled={report.total === 0 || pending}
						disabledReason={
							pending
								? "The counts for these filters are loading."
								: report.total === 0
									? "There is nothing to print."
									: undefined
						}
						onClick={() => window.print()}>
						Print
					</Button>
				}
			/>

			<Island aria-label="Report filters" aria-busy={pending || undefined}>
				<div className="grid min-w-0 gap-x-4 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
					<Field label="Site" htmlFor={`${ids}-site`}>
						<Select
							id={`${ids}-site`}
							value={site}
							onChange={event => choose({ site: event.target.value, round, from, to })}>
							<option value="">All sites</option>
							{sites.map(entry => (
								<option key={entry.code} value={entry.code}>
									{entry.name}
								</option>
							))}
						</Select>
					</Field>
					<Field label="Round Type" htmlFor={`${ids}-round`}>
						<Select
							id={`${ids}-round`}
							value={round}
							onChange={event =>
								choose({
									site,
									round: isRoundType(event.target.value) ? event.target.value : "",
									from,
									to
								})
							}>
							<option value="">All rounds</option>
							{ROUND_TYPES.map(type => (
								<option key={type} value={type}>
									{roundLabel(type)}
								</option>
							))}
						</Select>
					</Field>
					<Field label="Date Range" htmlFor={`${ids}-date-range`}>
						<Select
							id={`${ids}-date-range`}
							value={dateRange}
							onChange={event => chooseDateRange(event.target.value)}>
							<option value="all">All observation dates</option>
							<option value="custom">Custom observation dates</option>
						</Select>
					</Field>
					{dateRange === "custom" && (
						<>
							<Field label="From" htmlFor={`${ids}-from`}>
								<TextInput
									id={`${ids}-from`}
									type="date"
									value={from}
									onChange={event => chooseDays({ from: event.target.value, to })}
								/>
							</Field>
							<Field
								label="To"
								htmlFor={`${ids}-to`}
								error={backwards ? "The last day is before the first day." : undefined}>
								<TextInput
									id={`${ids}-to`}
									type="date"
									value={to}
									onChange={event => chooseDays({ from, to: event.target.value })}
								/>
							</Field>
						</>
					)}
				</div>
				<div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
					<p className="min-w-0 max-w-prose type-small text-ink-2">
						Every filter is applied to every observation. Days are in the project&apos;s time zone,{" "}
						{timeZone}.
					</p>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
						<p role="status" className="type-small text-ink-2">
							{`${formatCount(report.total)} ${report.total === 1 ? "observation" : "observations"} counted`}
						</p>
						{filtered && (
							<Button variant="outline" size="sm" onClick={clear}>
								Clear filters
							</Button>
						)}
					</div>
				</div>
			</Island>

			{report.total === 0 ? (
				<Island flush divided={false}>
					{nothingToCount ? (
						<ScreenState
							kind="empty"
							icon="file-text"
							title="No observations yet"
							body="Reports count the observations observers have uploaded. Records still on devices are not counted."
						/>
					) : (
						<ScreenState
							kind="filtered"
							title="No observations match these filters"
							body={
								backwards
									? "The last day is before the first day, so nothing can match."
									: "Change or clear the filters to see a report."
							}
							actions={
								<Button variant="ink" onClick={clear}>
									Clear filters
								</Button>
							}
						/>
					)}
				</Island>
			) : (
				<article
					data-report-sheet
					data-theme="day"
					aria-label="Report"
					className="mx-auto w-full max-w-270 rounded-thumb border border-line bg-island p-6 text-ink sm:p-14">
					<header className="flex flex-col gap-2 border-b-2 border-ink pb-6">
						<p className="type-mono-label text-ink-2">{projectName}</p>
						<h2 className="type-page text-ink">Observation summary</h2>
						<p className="type-body font-semibold text-ink">{scope}</p>
					</header>

					<p className="mt-6 type-section text-ink">
						{summarySentence(report, { clock: projectClock, round: round || null })}
					</p>
					{report.sampled && (
						<Note
							className="mt-4"
							title={`Observers, days and play types are counted from the newest ${formatCount(report.counted)}.`}>
							{`Zones and rounds count all ${formatCount(report.total)} observations. Narrow the days or choose a site to count every observer, day and play type.`}
						</Note>
					)}
					{unreadableForms > 0 && (
						<Note className="mt-4" tone="attention" title="Some answers could not be read.">
							{unreadableForms === 1
								? "One form version could not be loaded, so its play types are not counted."
								: `${unreadableForms} form versions could not be loaded, so their play types are not counted.`}
						</Note>
					)}

					<div className="mt-8 grid gap-x-10 gap-y-8 md:grid-cols-2">
						<Section title="By zone">
							<CountBars label="Observations by zone" rows={report.zones} />
						</Section>
						<Section title="By round">
							<CountBars label="Observations by round" rows={report.rounds} />
						</Section>
						<Section title={report.sampled ? "By play type, newest observations" : "By play type"}>
							{report.play ? (
								<CountBars label="Observations by play type" rows={report.play} />
							) : (
								<p className="type-body text-ink-2">
									No form in this report has a single-choice question marked as Play, so play types
									are not counted.
								</p>
							)}
						</Section>
						<Section title={report.sampled ? "By observer, newest observations" : "By observer"}>
							<CountBars label="Observations by observer" rows={report.observerBars} />
						</Section>
						<div className="md:col-span-2">
							<Section title={report.sampled ? "By day, newest observations" : "By day"}>
								<CountBars label="Observations by day" rows={report.days} />
								{report.daysLeftOut > 0 && (
									<p className="mt-3 type-small text-ink-2">
										Showing the newest {report.days.length} days.{" "}
										{report.daysLeftOut === 1
											? "1 earlier day is not shown."
											: `${report.daysLeftOut} earlier days are not shown.`}
									</p>
								)}
							</Section>
						</div>
					</div>

					<footer className="mt-10 border-t border-rule pt-4 type-small text-ink-2">
						<p>
							Data read {projectClock.dayTime(loadedAt)} · times in {timeZone}
						</p>
						<p className="mt-1">
							Form {report.formVersions.length === 1 ? "version" : "versions"}:{" "}
							<span className="type-mono-data">{report.formVersions.join(", ") || "none"}</span>
						</p>
					</footer>
				</article>
			)}

			<NotAvailable
				title="Saved report views"
				reason="A report is made from the filters on this page, and the page does not keep them."
				instead="Copy the address of this page to open the same report again."
			/>
		</div>
	);
}
