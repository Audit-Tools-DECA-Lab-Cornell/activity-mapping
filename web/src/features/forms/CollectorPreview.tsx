"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { AnswerTile } from "@/components/contour/AnswerTile";
import { Button } from "@/components/contour/Button";
import { controlFrame } from "@/components/contour/classes";
import { Icon } from "@/components/contour/Icon";
import { ModeStrip, type ModeStripIndex } from "@/components/contour/ModeStrip";
import { Note } from "@/components/contour/Note";
import { TextInput } from "@/components/contour/TextInput";
import { SitePlan } from "@/components/map/SitePlan";
import { cx } from "@/lib/cx";
import {
	type Answers,
	answerSummary,
	type AnswerValue,
	exportAnswers,
	type FormDefinition,
	isAnswered,
	isObserverQuestion,
	missingRequired,
	type ResolvedQuestion,
	type ReviewProblem,
	reviewProblems,
	visibleQuestions
} from "@/lib/forms";
import { MAP_PALETTES } from "@/lib/map-palette";
import { type ProjectedSite, zoneBounds } from "@/lib/plan";

import { previewAnswers, type PreviewCapture } from "./preview-answers";
import { PreviewNumberInput } from "./PreviewNumberInput";
import { PreviewTemporalInput } from "./PreviewTemporalInput";

/**
 * The collector as an observer would see this form, driven by the engine the device runs:
 * `visibleQuestions`, `pruneAnswers`, `reviewProblems`, `missingRequired` and `exportAnswers`. Answers,
 * the move on after a single choice, the review and the next observation (which carries the observer code)
 * follow the collector; the look is the Contour collector, always in Day.
 *
 * Answers live only in this component and are never sent. Editing the draft prunes them to the new shape
 * and keeps the observer on the question they were answering.
 */

export type PreviewDevice = "phone" | "tablet";

type Screen = "place" | "asking" | "review" | "finished";

/** The collector's auto-advance after a single choice: the `base` motion duration. */
const AUTO_ADVANCE_MS = 160;

export type CollectorPreviewProps = {
	form: FormDefinition;
	/** "workspace-check-v2 draft", under the map version in the header. */
	versionLabel: string;
	device: PreviewDevice;
	/** The site's plan, for the strip above the question. Null when no site has a map package yet. */
	plan: ProjectedSite | null;
	/** The zone observers collect in, hatched on the strip. */
	zoneId: string | null;
	siteName: string;
	/** The zone the point is in, "Zone A"; null when the site has no zones yet. */
	zoneName: string | null;
	/** "Standard round", or "Inventory round" for a form that asks only about a zone. */
	round: string;
	/** "v3"; null when there is no map package. */
	mapVersion: string | null;
	/** The question selected in the editor. The preview jumps to it when it is currently asked. */
	focusQuestionId?: string | null;
	observer?: { userId: string; code: string };
	captureInstant?: string;
};

export function CollectorPreview({
	form,
	versionLabel,
	device,
	plan,
	zoneId,
	siteName,
	zoneName,
	round,
	mapVersion,
	focusQuestionId = null,
	observer,
	captureInstant
}: CollectorPreviewProps) {
	const [capture, setCapture] = useState<PreviewCapture>(() => ({
		instant: captureInstant ?? new Date().toISOString(),
		observer
	}));
	const [answers, setAnswers] = useState<Answers>(() => previewAnswers(form, {}, capture));
	const [index, setIndex] = useState(0);
	const [screen, setScreen] = useState<Screen>("asking");
	const [finishedAnswers, setFinishedAnswers] = useState<Answers>({});
	const [blocked, setBlocked] = useState<readonly ReviewProblem[]>([]);

	const visible = useMemo(() => visibleQuestions(form, answers), [form, answers]);
	const safeIndex = Math.min(index, Math.max(visible.length - 1, 0));
	const current = visible[safeIndex] as ResolvedQuestion | undefined;
	const remaining = missingRequired(form, answers).length;

	const answersRef = useRef(answers);
	useEffect(() => {
		answersRef.current = answers;
	}, [answers]);
	const visibleRef = useRef(visible);
	useEffect(() => {
		visibleRef.current = visible;
	}, [visible]);

	// The draft changed shape: prune the answers to it and keep the observer where they were.
	const formRef = useRef(form);
	useEffect(() => {
		if (formRef.current === form) return;
		formRef.current = form;
		const pruned = previewAnswers(form, answersRef.current, capture);
		const next = visibleQuestions(form, pruned);
		setAnswers(pruned);
		setIndex(value => Math.min(value, Math.max(next.length - 1, 0)));
		if (next.length === 0) setScreen("asking");
	}, [form, capture]);

	// A question chosen in the editor: show it, when the answers so far ask it.
	const focusRef = useRef<string | null>(null);
	useEffect(() => {
		if (focusQuestionId === focusRef.current) return;
		focusRef.current = focusQuestionId;
		if (focusQuestionId === null) return;
		const target = visibleRef.current.findIndex(question => question.id === focusQuestionId);
		if (target === -1) return;
		setIndex(target);
		setScreen("asking");
		setBlocked([]);
	}, [focusQuestionId]);

	const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (advanceTimer.current) clearTimeout(advanceTimer.current);
		},
		[]
	);

	function commit(question: ResolvedQuestion, value: AnswerValue | undefined) {
		const draft: Record<string, AnswerValue> = { ...answersRef.current };
		if (value === undefined) delete draft[question.id];
		else draft[question.id] = value;
		const pruned = previewAnswers(form, draft, capture);
		const list = visibleQuestions(form, pruned);
		const found = list.findIndex(item => item.id === question.id);
		const at = found === -1 ? Math.min(safeIndex, Math.max(list.length - 1, 0)) : found;
		answersRef.current = pruned;
		setAnswers(pruned);
		setIndex(at);
		return { list, at };
	}

	function advance(list: readonly ResolvedQuestion[], at: number) {
		if (at + 1 >= list.length) setScreen("review");
		else setIndex(at + 1);
	}

	function choose(question: ResolvedQuestion, option: string) {
		const already = answersRef.current[question.id] === option;
		const { list, at } = commit(question, already ? undefined : option);
		if (already) return;
		if (advanceTimer.current) clearTimeout(advanceTimer.current);
		advanceTimer.current = setTimeout(() => advance(list, at), AUTO_ADVANCE_MS);
	}

	function toggle(question: ResolvedQuestion, option: string) {
		const value = answersRef.current[question.id];
		const selected = Array.isArray(value) ? value : [];
		const next = selected.includes(option) ? selected.filter(code => code !== option) : [...selected, option];
		commit(question, next.length > 0 ? next : undefined);
	}

	function write(question: ResolvedQuestion, raw: string) {
		commit(question, raw.trim() === "" ? undefined : raw);
	}

	function jumpTo(target: number) {
		setIndex(target);
		setScreen("asking");
		setBlocked([]);
	}

	function finish() {
		const problems = reviewProblems(form, answersRef.current);
		setBlocked(problems);
		if (problems.length > 0) return;
		setFinishedAnswers(answersRef.current);
		setScreen("finished");
	}

	function startNext() {
		const carried: Record<string, AnswerValue> = {};
		for (const question of form.questions.filter(question => isObserverQuestion(question, form.columnNaming))) {
			const answer = answersRef.current[question.id];
			if (answer !== undefined) carried[question.id] = answer;
		}
		const nextCapture = { instant: new Date().toISOString(), observer };
		setCapture(nextCapture);
		const pruned = previewAnswers(form, carried, nextCapture);
		setAnswers(pruned);
		setIndex(0);
		setScreen("asking");
		setFinishedAnswers({});
		setBlocked([]);
	}

	const step: ModeStripIndex = screen === "place" ? 0 : screen === "asking" ? 1 : 2;
	const tablet = device === "tablet";

	return (
		<div
			data-theme="day"
			role="region"
			aria-label={`Collector view, ${tablet ? "tablet" : "phone"}`}
			className={cx(
				"mx-auto w-full rounded-[2.75rem] bg-ink p-2.5 text-ink dusk:ring-1 dusk:ring-edge",
				"transition-[max-width] duration-(--ct-duration-base) ease-standard",
				tablet ? "max-w-[46rem]" : "max-w-[23rem]"
			)}>
			<div
				className={cx(
					"flex flex-col overflow-hidden rounded-[2.25rem] bg-ground",
					tablet ? "h-[34rem]" : "h-[42rem]"
				)}>
				<header className="flex shrink-0 items-start justify-between gap-3 px-4 pt-4">
					<div className="min-w-0">
						<p className="type-small font-semibold text-ink">{siteName}</p>
						<p className="text-xs leading-4 text-ink-2">
							{zoneName ? `${zoneName} · ` : ""}
							{round}
						</p>
					</div>
					{/* A long version code wraps beside the place rather than widen the page. */}
					<div className="max-w-3/5 shrink-0 text-right font-mono text-xs leading-4 [overflow-wrap:anywhere] text-ink-2">
						<p>{mapVersion ? `MAP ${mapVersion}` : "NO MAP YET"}</p>
						<p>{versionLabel}</p>
					</div>
				</header>
				<ModeStrip
					steps={["Place", "Answer", "Review"]}
					current={step}
					onSelect={index => (index === 0 ? setScreen("place") : jumpTo(safeIndex))}
					label="Collection steps"
					className="mx-3 mt-3 shrink-0"
				/>
				<div className={cx("mt-3 flex min-h-0 flex-1", tablet ? "flex-row gap-3 px-4 pb-4" : "flex-col")}>
					<PlanStrip
						plan={plan}
						zoneId={zoneId}
						className={
							tablet ? "min-h-0 flex-[1.38] rounded-[1.375rem]" : "mx-4 h-28 shrink-0 rounded-thumb"
						}
					/>
					<div
						className={cx(
							"flex min-h-0 min-w-0 flex-1 flex-col bg-island",
							tablet
								? "rounded-[1.375rem] border border-line"
								: "mt-3 rounded-t-[1.375rem] border-t border-line"
						)}>
						{screen === "place" ? (
							<PlacePanel zoneName={zoneName} onAnswer={() => setScreen("asking")} />
						) : screen === "asking" ? (
							current ? (
								<AskingPanel
									key={current.id}
									question={current}
									value={answers[current.id]}
									position={safeIndex + 1}
									total={visible.length}
									remaining={remaining}
									columns={Math.max(1, Math.min(current.columns, tablet ? 3 : 2))}
									onChoose={option => choose(current, option)}
									onToggle={option => toggle(current, option)}
									onWrite={value => write(current, value)}
									onNumber={value => commit(current, value)}
									onTemporal={value => commit(current, value)}
									onBack={() =>
										safeIndex === 0 ? setScreen("place") : setIndex(value => Math.max(0, value - 1))
									}
									onNext={() => advance(visible, safeIndex)}
								/>
							) : (
								<div className="flex flex-1 flex-col justify-center gap-2 px-4">
									<p className="type-island text-ink">No questions to ask yet</p>
									<p className="type-small text-ink-2">
										This draft has no questions. Add one and it appears here as an observer sees it.
									</p>
								</div>
							)
						) : screen === "review" ? (
							<ReviewPanel
								visible={visible}
								answers={answers}
								blocked={blocked}
								onJump={jumpTo}
								onKeepAnswering={() => jumpTo(safeIndex)}
								onFinish={finish}
							/>
						) : (
							<FinishedPanel form={form} answers={finishedAnswers} onNext={startNext} />
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/* ── The plan strip ───────────────────────────────────────────────────────── */

function PlanStrip({
	plan,
	zoneId,
	className
}: {
	plan: ProjectedSite | null;
	zoneId: string | null;
	className?: string;
}) {
	if (!plan)
		return (
			<div className={cx("flex items-center justify-center border border-line bg-well px-4", className)}>
				<p className="text-center type-small text-ink-2">
					The map is not shown here. Observers see their site&apos;s map in the app.
				</p>
			</div>
		);
	const zone = plan.zones.find(candidate => candidate.id === zoneId) ?? plan.zones[0];
	const observation = MAP_PALETTES.day.observation;
	const box = zone ? zoneBounds(zone) : plan.bounds;
	const pad = 24;
	const viewBox = [
		box.minX - pad,
		box.minY - pad,
		box.maxX - box.minX + pad * 2,
		box.maxY - box.minY + pad * 2
	] as const;
	const [px, py] = zone ? zone.centroid : [plan.width / 2, plan.height / 2];

	return (
		<div className={cx("relative overflow-hidden border border-line", className)}>
			<SitePlan
				site={plan}
				palette="day"
				title={`${plan.name} · Day plan, ${zone?.name ?? "site"} with the placed point`}
				zones={zone ? { [zone.id]: { hatched: true, emphasis: "focus" } } : undefined}
				viewBox={viewBox}
				fit="slice"
				detail="thumbnail"
				className="absolute inset-0 size-full">
				<g transform={`translate(${px + 18} ${py + 6})`}>
					{[0, 90, 180, 270].map(angle => (
						<line
							key={angle}
							x1={0}
							y1={-9}
							x2={0}
							y2={-13}
							transform={`rotate(${angle})`}
							stroke={observation.fill}
							strokeWidth={2}
							strokeLinecap="round"
						/>
					))}
					<circle r={5.5} fill={observation.fill} stroke={observation.ring} strokeWidth={2} />
				</g>
			</SitePlan>
		</div>
	);
}

/* ── Place ────────────────────────────────────────────────────────────────── */

function PlacePanel({ zoneName, onAnswer }: { zoneName: string | null; onAnswer: () => void }) {
	return (
		<>
			<div className="min-h-0 flex-1 animate-fade-in overflow-y-auto px-4 pt-4 pb-4">
				<p className="type-mono-label text-ink-2">Place · point placed</p>
				<h3 className="mt-2 type-island text-ink">
					{zoneName ? `The point is in ${zoneName}.` : "The point is placed."}
				</h3>
				<p className="mt-2 type-small text-ink-2">
					In the app the observer places a point on the map first. Here the point stays where it is, so you
					can try the questions.
				</p>
			</div>
			<div className="flex shrink-0 items-center gap-3 border-t border-rule px-4 py-3">
				<span className="flex-1" />
				<Button variant="ink" size="sm" iconRight="arrow-right" onClick={onAnswer}>
					Answer the questions
				</Button>
			</div>
		</>
	);
}

/* ── Asking ───────────────────────────────────────────────────────────────── */

function AskingPanel({
	question,
	value,
	position,
	total,
	remaining,
	columns,
	onChoose,
	onToggle,
	onWrite,
	onNumber,
	onTemporal,
	onBack,
	onNext
}: {
	question: ResolvedQuestion;
	value: AnswerValue | undefined;
	position: number;
	total: number;
	remaining: number;
	columns: number;
	onChoose: (option: string) => void;
	onToggle: (option: string) => void;
	onWrite: (value: string) => void;
	onNumber: (value: number | string | undefined) => void;
	onTemporal: (value: string | undefined) => void;
	onBack: () => void;
	onNext: () => void;
}) {
	const answered = isAnswered(value);
	const selectedOne = typeof value === "string" ? value : "";
	const selectedMany = Array.isArray(value) ? value : [];
	const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
	const last = position >= total;

	return (
		<>
			<div className="min-h-0 flex-1 animate-fade-in overflow-y-auto px-4 pt-4 pb-4">
				<div className="flex items-baseline justify-between gap-3 type-mono-label text-ink-2">
					<p>
						Question {position} of {total}
					</p>
					<p>{question.required ? "Required" : "Optional"}</p>
				</div>
				<h3 className="mt-2 text-2xl leading-7 [overflow-wrap:anywhere] font-semibold tracking-[-0.012em] text-ink">
					{question.label}
				</h3>
				{question.hint && <p className="mt-2 type-small text-ink-2">{question.hint}</p>}
				{question.openedBy && (
					<p className="mt-3 inline-flex items-start gap-2 type-small text-ink-2">
						<Icon name="info" size={16} className="mt-0.5 shrink-0" />
						{question.openedBy}
					</p>
				)}

				{(question.kind === "one" || question.kind === "many") && question.options.length > 0 && (
					<div
						role="group"
						aria-label={question.label}
						className="mt-4 grid gap-2"
						style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
						{question.options.map(option => (
							<AnswerTile
								key={option.code}
								selected={
									question.kind === "one"
										? selectedOne === option.code
										: selectedMany.includes(option.code)
								}
								onClick={() =>
									question.kind === "one" ? onChoose(option.code) : onToggle(option.code)
								}>
								{option.label}
							</AnswerTile>
						))}
					</div>
				)}

				{(question.kind === "one" || question.kind === "many") &&
					question.options.length === 0 &&
					!question.optionsPending && (
						<p className="mt-4 type-small text-ink-2">
							The options follow an earlier answer. Answer it first and they appear here.
						</p>
					)}

				{question.optionsPending && (
					<Note tone="waiting" icon="flag" className="mt-4 type-small">
						{question.optionsPending}
					</Note>
				)}

				{question.kind === "text" && (!question.valueSource || question.valueSource === "manual") && (
					<div className="mt-4">
						<textarea
							aria-label={question.label}
							value={text}
							maxLength={question.maxLength}
							rows={question.rows ?? 3}
							placeholder={question.placeholder}
							onChange={event => onWrite(event.target.value)}
							className={cx(controlFrame({}), "resize-none px-3 py-2 type-body")}
						/>
						{question.maxLength !== undefined && (
							<p className="mt-1 text-right type-mono-data text-ink-2">
								{Array.from(text).length} / {question.maxLength}
							</p>
						)}
					</div>
				)}

				{question.kind === "number" && (
					<PreviewNumberInput
						value={typeof value === "number" || typeof value === "string" ? value : undefined}
						decimal={question.numberMode === "decimal"}
						label={question.label}
						onChange={onNumber}
					/>
				)}
				{question.kind === "dateTime" &&
					question.dateTime &&
					(!question.valueSource || question.valueSource === "manual") && (
						<PreviewTemporalInput
							key={JSON.stringify(question.dateTime)}
							config={question.dateTime}
							value={typeof value === "string" ? value : undefined}
							onChange={onTemporal}
						/>
					)}
				{question.valueSource && question.valueSource !== "manual" && (
					<div className="mt-4 flex flex-col gap-2">
						<TextInput aria-label={question.label} readOnly value={answerSummary(question, value)} />
						<p className="type-small text-ink-2">
							Recorded automatically:{" "}
							{question.valueSource === "accountId"
								? "signed-in observer account ID"
								: question.valueSource === "observerCode"
									? "observer initials/code at placement"
									: "observation capture time"}
							.
						</p>
						{!isAnswered(value) && (
							<p className="type-small text-attention">
								The automatic value is unavailable in this preview.
							</p>
						)}
					</div>
				)}

				{question.protocolFlag && (
					<Note tone="waiting" icon="flag" title="Protocol note." className="mt-4 type-small">
						{question.protocolFlag}
					</Note>
				)}
			</div>

			<div className="flex shrink-0 items-center gap-3 border-t border-rule px-4 py-3">
				<Button variant="outline" size="sm" onClick={onBack}>
					Back
				</Button>
				<p className="min-w-0 flex-1 text-xs leading-4 text-ink-2" aria-live="polite">
					{remaining === 0 ? "Required answers complete" : `${remaining} required remaining`}
				</p>
				<Button variant={answered || last ? "ink" : "soft"} size="sm" onClick={onNext}>
					{last ? "Review" : "Next"}
				</Button>
			</div>
		</>
	);
}

/* ── Review ───────────────────────────────────────────────────────────────── */

function ReviewPanel({
	visible,
	answers,
	blocked,
	onJump,
	onKeepAnswering,
	onFinish
}: {
	visible: readonly ResolvedQuestion[];
	answers: Answers;
	blocked: readonly ReviewProblem[];
	onJump: (index: number) => void;
	onKeepAnswering: () => void;
	onFinish: () => void;
}) {
	const answered = visible.filter(question => isAnswered(answers[question.id])).length;

	return (
		<>
			<div className="min-h-0 flex-1 animate-fade-in overflow-y-auto px-4 pt-4 pb-4">
				<p className="type-mono-label text-ink-2">Review · before saving</p>
				<h3 className="mt-2 type-island text-ink">
					{answered} of {visible.length} answered
				</h3>
				{blocked.length > 0 && (
					<Note tone="attention" live="polite" className="mt-3 type-small">
						{blocked.length === 1 ? "1 answer needs" : `${blocked.length} answers need`} attention. Nothing
						is lost; open each one below.
					</Note>
				)}
				<ul className="mt-3 divide-y divide-rule">
					{visible.map((question, position) => {
						const value = answers[question.id];
						const flagged = blocked.some(problem => problem.question.id === question.id);
						return (
							<li key={question.id}>
								<button
									type="button"
									onClick={() => onJump(position)}
									className="flex min-h-11 w-full flex-col items-start gap-0.5 py-2 text-left hover:bg-well">
									<span className="type-small text-ink-2">{question.label}</span>
									<span
										className={cx(
											"type-small font-semibold",
											flagged ? "text-attention" : isAnswered(value) ? "text-ink" : "text-ink-2"
										)}>
										{flagged && (
											<Icon
												name="triangle-alert"
												size={14}
												className="mr-1 inline align-[-2px]"
											/>
										)}
										{answerSummary(question, value)}
									</span>
								</button>
							</li>
						);
					})}
				</ul>
			</div>
			<div className="flex shrink-0 items-center gap-3 border-t border-rule px-4 py-3">
				<Button variant="outline" size="sm" onClick={onKeepAnswering}>
					Back
				</Button>
				<span className="flex-1" />
				<Button variant="ink" size="sm" icon="check" onClick={onFinish}>
					Finish
				</Button>
			</div>
		</>
	);
}

/* ── Finished ─────────────────────────────────────────────────────────────── */

function exportValue(value: AnswerValue): string {
	return Array.isArray(value) ? value.join(", ") : String(value);
}

function FinishedPanel({ form, answers, onNext }: { form: FormDefinition; answers: Answers; onNext: () => void }) {
	const { columns, withoutColumn } = exportAnswers(form, answers);
	const rows = Object.entries(columns);

	return (
		<>
			<div className="min-h-0 flex-1 animate-fade-in overflow-y-auto px-4 pt-4 pb-4">
				<Note tone="saved" live="polite" title="Finished." className="type-small">
					Nothing was stored. In the app, this is where the observation is saved on the device.
				</Note>
				<p className="mt-4 type-mono-label text-ink-2">What lands in the export</p>
				{rows.length === 0 ? (
					<p className="mt-2 type-small text-ink-2">Nothing answered yet.</p>
				) : (
					<dl className="mt-2 flex flex-col gap-1 type-mono-data">
						{rows.map(([column, value]) => (
							<div key={column} className="flex flex-wrap gap-x-2">
								<dt className="text-ink-2">{column}</dt>
								<dd className="text-ink">{exportValue(value)}</dd>
							</div>
						))}
					</dl>
				)}
				{withoutColumn.length > 0 && (
					<p className="mt-3 type-small text-ink-2">
						No export column yet:{" "}
						<span className="type-mono-data text-ink">
							{withoutColumn.map(question => question.code).join(", ")}
						</span>
					</p>
				)}
			</div>
			<div className="shrink-0 border-t border-rule px-4 py-3">
				<Button variant="ink" size="sm" fullWidth onClick={onNext}>
					Start the next observation
				</Button>
			</div>
		</>
	);
}
