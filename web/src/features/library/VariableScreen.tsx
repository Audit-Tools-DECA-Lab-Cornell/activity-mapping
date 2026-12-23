"use client";

import { useRouter } from "next/navigation";
import { type RefObject, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";

import { Button, ButtonLink } from "@/components/contour/Button";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { FactsList } from "@/components/contour/FactsList";
import { Icon } from "@/components/contour/Icon";
import { Island } from "@/components/contour/Island";
import { Note } from "@/components/contour/Note";
import { RadioRows } from "@/components/contour/RadioRows";
import { TextLink } from "@/components/contour/TextLink";
import { useToast } from "@/components/contour/Toast";
import { causeOf, rejectedWith, rejectionCopy } from "@/lib/action-rejection";
import { UNCONFIRMED_CHANGE_COPY } from "@/lib/api/errors";
import { PRODUCT_NAME } from "@/lib/brand";
import { clock } from "@/lib/time";
import type { Result } from "@/lib/workspace/types";

import { CollectorPreview } from "../forms/CollectorPreview";
import { FORMAT_LABEL, isZoneForm, toForm } from "../forms/model";
import { guardedPush } from "../shell/navigationGuard";
import { useLeaveGuard } from "../shell/useLeaveGuard";
import {
	createVariablesAction,
	readLibraryAction,
	readVariableAction,
	replaceVariableAction,
	type VariableReadResult
} from "./actions";
import { DeleteVariableDialog, type LibraryActionScope } from "./DeleteVariableDialog";
import { type Destination, type DestinationOption, destinationValue } from "./levels";
import { LEVEL_LABEL, levelLabel, libraryGroups } from "./model";
import { parentsOf } from "./pick";
import type { Library, LibraryEntry, LibraryVariable, VariableDetail, VariableUsage } from "./schema";
import type { UsageReach } from "./source";
import { VariableDetails } from "./VariableDetails";
import {
	blankDraft,
	draftOf,
	draftProblems,
	firstProblem,
	observerDefinition,
	problemTarget,
	type References,
	referencesFor,
	replaceBody,
	sameDraft,
	settingsOf,
	type VariableDraft,
	VariableSettings
} from "./VariableSettings";
import { VariableUsagePanel } from "./VariableUsagePanel";
import {
	blockerText,
	createCandidates,
	type CreateItem,
	elsewhereText,
	GONE_COPY,
	issueText,
	landedReplace,
	type LibraryWriteFailure,
	refusalNames,
	STALE_COPY
} from "./write-result";

/**
 * One variable's page (WEB-63, LIBRARY-UI.md 4.3), and the same page for a new one. Three columns, stacked
 * below 1024 px: Settings, the question as observers see it, and where it is used. Saving is explicit; the
 * leave guard asks before unsaved edits are lost. Who may change a variable comes from the API (`canEdit`);
 * anyone else reads facts, with one line saying why, and no control that cannot act.
 *
 * A change is sent once. When its answer is lost the page reads the variable back and says what it finds; it
 * never sends the change again by itself (plan 2.4).
 */

type Common = {
	scope: LibraryActionScope;
	/** The library on screen: names, levels, groups and the variables a display rule may use. */
	library: Library;
	/** The project the page is in; null on the organization's page. */
	projectId: string | null;
	libraryHref: string;
	/** Where variable pages live: `…/library/variables`, to which a variable's id is added. */
	variablesHref: string;
	/** The place shown at the top of the observers' view: the project, the organization or the site. */
	placeName: string;
	/** The time zone a new date or time answer starts in, and in which a date is shown. */
	timeZone: string;
	/** When the page was read, for an answer recorded at capture time, as the form editor's view does. */
	captureInstant: string;
	/** The signed-in person, for an answer recorded from the observer's account or code; absent when unknown. */
	observer?: { userId: string; code: string };
};

export type VariableScreenProps = Common &
	(
		| {
				mode: "edit";
				detail: VariableDetail;
				usage: Result<VariableUsage>;
				canEdit: boolean;
				/** "open" for a project viewer, whose usage counts only the forms they can open. */
				reach: UsageReach;
		  }
		| {
				mode: "create";
				/** The levels this person may add to, in the order the level question lists them. */
				destinations: readonly DestinationOption[];
				/** From the Library page's level filter; null asks first. */
				initialDestination: Destination | null;
		  }
	);

export function VariableScreen(props: VariableScreenProps) {
	return props.mode === "edit" ? <EditVariable {...props} /> : <CreateVariable {...props} />;
}

/* ── What the page says after an action ───────────────────────────────────── */

type Line = { readonly text: string; readonly href?: string };
type RefusedFields = Partial<Record<"code" | "group" | "section", string>>;

type Notice =
	/** A problem found before sending; the fields say where. */
	| { readonly kind: "problem"; readonly message: string }
	| {
			readonly kind: "refused";
			readonly message: string;
			readonly lines: readonly Line[];
			readonly fields: RefusedFields;
	  }
	/** Refused for fields only, each said beside its field. */
	| { readonly kind: "fields"; readonly fields: RefusedFields }
	| { readonly kind: "stale"; readonly message: string }
	| { readonly kind: "gone" }
	/** A lost reply that could not be read back: says nothing landed or not, and reads again on request. */
	| { readonly kind: "unconfirmed"; readonly check: () => void }
	| { readonly kind: "unchanged" }
	| { readonly kind: "landed" }
	| { readonly kind: "rejected"; readonly message: string }
	| { readonly kind: "reload-failed"; readonly message: string }
	| { readonly kind: "not-found"; readonly message: string; readonly check: () => void }
	| {
			readonly kind: "candidate";
			readonly entry: LibraryEntry;
			readonly library: Library;
			/** What was sent, to tell what was typed since. */
			readonly sent: VariableDraft;
	  };

/** A new variable that was saved while more was typed, so the page did not leave for its own page. */
type Added = { readonly code: string; readonly level: string; readonly id: string; readonly sent: VariableDraft };

const LANDED = `Saved. ${PRODUCT_NAME} confirmed it after the connection dropped.`;
const UNCHANGED = `${PRODUCT_NAME} could not confirm the save. This variable is unchanged in the library. Your edits are still here. Save again when you are connected.`;
const EDIT_NOTE = "Forms that already use this variable keep their copy. Only future use changes.";
const ORG_ONLY = "Only organization owners and admins can change Organization variables.";
const MANAGERS_ONLY = "Only project managers can change this variable.";
const FOUND = "A variable with this code is in the library. Check it is the one you saved before you use it.";

/**
 * The notice once the draft changes: what a refusal said beside a field goes when that field is edited, since it
 * spoke of the old value. The rest of the notice stays until the next save.
 */
function afterEdit(notice: Notice | null, before: VariableDraft, after: VariableDraft): Notice | null {
	if (notice?.kind !== "refused" && notice?.kind !== "fields") return notice;
	const changed = {
		code: before.question.code !== after.question.code,
		group: before.group !== after.group,
		section: before.section !== after.section
	};
	const fields: RefusedFields = {};
	for (const key of ["code", "group", "section"] as const)
		if (notice.fields[key] && !changed[key]) fields[key] = notice.fields[key];
	if (notice.kind === "fields") return Object.keys(fields).length > 0 ? { kind: "fields", fields } : null;
	return { ...notice, fields };
}

/**
 * Moves focus to the first element matching `selector` inside `ref`, after the render that shows it (`focus()`
 * asks for it): the first field with an error, or the way back once the variable is gone.
 */
function useFocusAfter(selector: string): {
	ref: RefObject<HTMLDivElement | null>;
	/** Asks for focus after the next render; `other` names a different target for this once. */
	focus: (other?: string | null) => void;
} {
	const ref = useRef<HTMLDivElement>(null);
	const [turn, setTurn] = useState({ n: 0, selector });
	useEffect(() => {
		if (turn.n > 0) ref.current?.querySelector<HTMLElement>(turn.selector)?.focus();
	}, [turn]);
	return { ref, focus: other => setTurn(current => ({ n: current.n + 1, selector: other ?? selector })) };
}

/** Whether this page is still on screen, for an answer that arrives after the person has gone elsewhere. */
function useHere(): RefObject<boolean> {
	const here = useRef(true);
	useEffect(() => {
		here.current = true;
		return () => {
			here.current = false;
		};
	}, []);
	return here;
}

const INVALID = '[aria-invalid="true"]';
/** The first field of the settings: where focus goes once Reload has replaced them. */
const FIRST_FIELD = 'input:not([type="hidden"]), select, textarea';

/** A problem said when Save was pressed follows the draft: the first one left, or nothing once all are fixed. */
function shownNotice(notice: Notice | null, problem: string | null): Notice | null {
	if (notice?.kind !== "problem") return notice;
	return problem ? { kind: "problem", message: problem } : null;
}

/** The lines a refusal names: each problem, and each variable it says still needs this one, linked when listed. */
function refusalLines(
	failure: LibraryWriteFailure,
	context: { library: Library; projectId: string | null; variableId: string; sent: unknown },
	variableHref: (id: string) => string
): Line[] {
	const links = failure.blockers?.variables ?? [];
	// A dependent the read on screen does not list (another project's) is named by the code the API sent.
	const names = refusalNames(context.library, links);
	const listed = (id: string | undefined) =>
		id !== undefined && context.library.variables.some(({ variable }) => variable.id.toLowerCase() === id);
	const lines: Line[] = [];
	const named = new Set<string>();
	for (const issue of failure.issues) {
		const id = issue.variable_ids?.[0]?.toLowerCase();
		if (id) named.add(id);
		const link = id ? links.find(candidate => candidate.id.toLowerCase() === id) : undefined;
		lines.push({
			text: `${issueText(issue, names, context.sent)}${link ? elsewhereText(link, context.projectId) : ""}`,
			href: listed(id) && id ? variableHref(id) : undefined
		});
	}
	for (const link of links) {
		const id = link.id.toLowerCase();
		if (named.has(id)) continue;
		lines.push({
			text: blockerText(link, { ...context, issues: failure.issues }),
			href: listed(id) ? variableHref(id) : undefined
		});
	}
	// Two issues can say the same about one variable (two shared columns); each sentence is said once.
	return lines.filter((line, index) => lines.findIndex(other => other.text === line.text) === index);
}

function NoticeNote({
	notice,
	libraryHref,
	timeZone,
	busy,
	onReload,
	onOpen
}: {
	notice: Notice | null;
	libraryHref: string;
	timeZone: string;
	busy: boolean;
	onReload?: () => void;
	/** Opens a variable's own page by its id. */
	onOpen?: (id: string) => void;
}) {
	if (!notice || notice.kind === "fields") return null;
	switch (notice.kind) {
		case "problem":
		case "rejected":
			return (
				<Note tone="attention" live="polite">
					{notice.message}
				</Note>
			);
		case "refused":
			return (
				<Note tone="attention" live="polite" title={notice.message}>
					{notice.lines.length > 0 && (
						<ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
							{notice.lines.map(line => (
								<li key={line.text} className="[overflow-wrap:anywhere]">
									{line.href ? (
										<TextLink tone="ink" href={line.href}>
											{line.text}
										</TextLink>
									) : (
										line.text
									)}
								</li>
							))}
						</ul>
					)}
				</Note>
			);
		case "stale":
		case "reload-failed":
			return (
				<div className="flex flex-col gap-3">
					<Note tone="attention" live="polite">
						{notice.message}
					</Note>
					{onReload && (
						<div>
							<Button
								variant="ink"
								icon="refresh-cw"
								busy={busy}
								busyLabel="Reloading"
								onClick={onReload}>
								{notice.kind === "stale" ? "Reload" : "Try again"}
							</Button>
						</div>
					)}
				</div>
			);
		case "gone":
			return (
				<div className="flex flex-col gap-3">
					<Note tone="attention" live="polite">
						{GONE_COPY}
					</Note>
					<div>
						<ButtonLink variant="ink" icon="arrow-left" href={libraryHref}>
							Back to Library
						</ButtonLink>
					</div>
				</div>
			);
		case "unconfirmed":
		case "not-found":
			return (
				<div className="flex flex-col gap-3">
					<Note tone="waiting" live="polite">
						{notice.kind === "unconfirmed" ? UNCONFIRMED_CHANGE_COPY : notice.message}
					</Note>
					<div>
						<Button variant="ink" icon="refresh-cw" busy={busy} busyLabel="Checking" onClick={notice.check}>
							Check again
						</Button>
					</div>
				</div>
			);
		case "unchanged":
			return (
				<Note tone="waiting" live="polite">
					{UNCHANGED}
				</Note>
			);
		case "landed":
			return (
				<Note tone="saved" live="polite">
					{LANDED}
				</Note>
			);
		case "candidate":
			return <Candidate entry={notice.entry} library={notice.library} timeZone={timeZone} onOpen={onOpen} />;
	}
}

/** Stays until the page leaves, whatever the next save says: the variable is in the library from now on. */
function AddedNote({ added, onOpen }: { added: Added; onOpen: () => void }) {
	return (
		<div className="flex flex-col gap-3">
			<Note tone="waiting" live="polite">
				<span className="[overflow-wrap:anywhere]">
					{added.code} is in the {added.level} library. What you typed after you saved is not in it.
				</span>
			</Note>
			<div>
				<Button variant="ink" icon="arrow-right" onClick={onOpen}>
					Open {added.code}
				</Button>
			</div>
		</div>
	);
}

/** A variable a lost create may have made, shown for the person to check, never adopted without their click. */
function Candidate({
	entry,
	library,
	timeZone,
	onOpen
}: {
	entry: LibraryEntry;
	library: Library;
	timeZone: string;
	onOpen?: (id: string) => void;
}) {
	const { variable } = entry;
	return (
		<div className="flex flex-col gap-4">
			<Note tone="waiting" live="polite">
				{FOUND}
			</Note>
			<FactsList
				labelWidth="max-content"
				className="[&_dd]:[overflow-wrap:anywhere]"
				items={[
					{ label: "Code", value: variable.code, mono: true },
					{ label: "Question Text", value: variable.settings.label },
					{ label: "Data column", value: variable.settings.exportColumn, mono: true },
					{ label: "Level", value: levelLabel(variable, library.sites) },
					{ label: "Revision", value: String(variable.revision) },
					...(variable.created_at
						? [{ label: "Added", value: clock(timeZone).dayTime(variable.created_at) }]
						: [])
				]}
			/>
			{onOpen && (
				<div>
					<Button variant="ink" icon="arrow-right" onClick={() => onOpen(variable.id)}>
						Open {variable.code}
					</Button>
				</div>
			)}
		</div>
	);
}

/* ── The observers' column ────────────────────────────────────────────────── */

function ObserversColumn({
	draft,
	references,
	library,
	title,
	placeName,
	versionLabel,
	captureInstant,
	observer
}: {
	draft: VariableDraft;
	references: References;
	library: Library;
	title: string;
	placeName: string;
	versionLabel: string;
	captureInstant: string;
	observer?: { userId: string; code: string };
}) {
	const id = useId();
	const { raw, focusId } = useMemo(
		() => observerDefinition(draft, references, library, title),
		[draft, references, library, title]
	);
	const form = useMemo(() => toForm(raw), [raw]);
	return (
		<section aria-labelledby={id} className="flex min-w-0 flex-col gap-4">
			<h2 id={id} className="type-island text-ink">
				What observers see
			</h2>
			<CollectorPreview
				form={form}
				versionLabel={versionLabel}
				device="phone"
				plan={null}
				zoneId={null}
				siteName={placeName}
				zoneName={null}
				round={isZoneForm(raw) ? "Inventory round" : "Standard round"}
				mapVersion={null}
				focusQuestionId={focusId}
				captureInstant={captureInstant}
				{...(observer ? { observer } : {})}
			/>
		</section>
	);
}

/** The place observers would be in: a site variable's own site, else the page's project or organization. */
function placeOf(variable: Pick<LibraryVariable, "level" | "site_id">, library: Library, fallback: string): string {
	if (variable.level !== "site") return fallback;
	return library.sites.find(site => site.id === variable.site_id)?.name ?? fallback;
}

const GRID = "grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.9fr)]";

/* ── An existing variable ─────────────────────────────────────────────────── */

type Editing = {
	readonly loaded: VariableDetail;
	readonly references: References;
	/** The loaded variable as a draft: the page has unsaved changes while the draft differs from it. */
	readonly base: VariableDraft;
};

function destinationOf(variable: Pick<LibraryVariable, "level" | "site_id">): Destination | null {
	if (variable.level === "organization" || variable.level === "project") return { level: variable.level };
	if (variable.level === "site" && variable.site_id) return { level: "site", siteId: variable.site_id };
	return null;
}

function editingOf(detail: VariableDetail, library: Library): Editing {
	const references = referencesFor(library, destinationOf(detail), detail.id, parentsOf(detail));
	return { loaded: detail, references, base: draftOf(detail, references) };
}

function ReadOnlySettings({ variable, library }: { variable: VariableDetail; library: Library }) {
	const byId = useMemo(() => new Map(library.variables.map(({ variable: other }) => [other.id, other])), [library]);
	const line = variable.level === "universal" ? null : variable.level === "organization" ? ORG_ONLY : MANAGERS_ONLY;
	return (
		<div className="flex min-w-0 flex-col gap-5">
			{line && (
				<p className="flex items-start gap-2 type-small text-ink-2">
					<Icon name="lock" size={16} className="mt-0.5 shrink-0" />
					{line}
				</p>
			)}
			<FactsList
				labelWidth="minmax(7rem, 11rem)"
				className="[&_dd]:[overflow-wrap:anywhere]"
				items={[
					{ label: "Question Text", value: variable.settings.label },
					{ label: "Answer format", value: FORMAT_LABEL[variable.settings.kind] },
					{ label: "Group", value: variable.group }
				]}
			/>
			<VariableDetails variable={variable} byId={byId} />
		</div>
	);
}

function EditVariable({
	scope,
	library,
	projectId,
	libraryHref,
	variablesHref,
	placeName,
	timeZone,
	captureInstant,
	observer,
	detail,
	usage: usageProp,
	canEdit,
	reach
}: Common & Extract<VariableScreenProps, { mode: "edit" }>) {
	const toast = useToast();
	const [editing, setEditing] = useState<Editing>(() => editingOf(detail, library));
	const [draft, setDraft] = useState<VariableDraft>(editing.base);
	const [usage, setUsage] = useState(usageProp);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [confirmReload, setConfirmReload] = useState(false);
	const [saving, startSave] = useTransition();
	const [reloading, startReload] = useTransition();
	const [retrying, startRetry] = useTransition();
	const [seen, setSeen] = useState({ detail, usage: usageProp });

	const { loaded, references } = editing;
	const dirty = canEdit && !sameDraft(draft, editing.base);
	const guard = useLeaveGuard(dirty);
	const problems = useMemo(() => draftProblems(draft, references, false), [draft, references]);
	const problem = firstProblem(problems);
	const groups = useMemo(() => libraryGroups(library.variables).map(group => group.name), [library]);
	const variableHref = (id: string) => `${variablesHref}/${id}`;
	const problemFocus = useFocusAfter(INVALID);
	// Save goes when a save turns out stale or the variable gone; focus moves to the way on (Reload, Back to Library).
	const noticeFocus = useFocusAfter("a[href], button");

	function adopt(next: VariableDetail) {
		const fresh = editingOf(next, library);
		setEditing(fresh);
		setDraft(fresh.base);
	}

	// The page is rendered again after a save elsewhere on it (the action refreshes the organization's pages):
	// newer counts are taken as they come, a newer revision only while nothing here is unsaved.
	if (seen.detail !== detail || seen.usage !== usageProp) {
		setSeen({ detail, usage: usageProp });
		if (seen.usage !== usageProp) setUsage(usageProp);
		if (seen.detail !== detail && detail.revision > loaded.revision && !dirty) adopt(detail);
	}

	// What an answer that arrives later compares with: the page as it is then, not as it was when sent.
	const latest = useRef({ dirty, loaded, draft, guard });
	useEffect(() => {
		latest.current = { dirty, loaded, draft, guard };
	});
	const here = useHere();
	// "Leave without saving" puts the fields back, which is not newer typing for a save that still lands.
	const dropped = useRef(false);

	/** Everything typed is saved: goes on to where the person is asking to go now, if they still are. */
	function leaveIfAsked(sent: VariableDraft) {
		const now = latest.current;
		if (now.guard.leavingTo !== null && sameDraft(now.draft, sent)) now.guard.leave();
	}

	/**
	 * The variable and its usage, read again. A newer revision replaces the page's only while nothing is unsaved.
	 * A read that fails says so where the usage was: what uses the variable is not known either. A variable found
	 * gone is said on the page, unless the delete dialog asked: it says so itself while it is open.
	 */
	async function reread(from: "page" | "dialog" = "page"): Promise<VariableReadResult | null> {
		let read: VariableReadResult;
		try {
			read = await readVariableAction({ scope, variable: loaded.id });
		} catch (error) {
			setUsage({
				ok: false,
				failure: {
					code: "unknown",
					kind: "retry",
					message: rejectedWith(error, "read", "").replace(/\s+/g, " ").trim()
				}
			});
			return null;
		}
		if (read.status === "done") {
			setUsage(read.usage);
			if (read.detail.etag !== latest.current.loaded.etag) {
				if (latest.current.dirty) setNotice({ kind: "stale", message: STALE_COPY });
				else adopt(read.detail);
			}
		} else if (read.status === "gone") {
			if (from === "page") setNotice({ kind: "gone" });
		} else
			setUsage({ ok: false, failure: { code: read.failure.code, kind: "retry", message: read.failure.message } });
		return read;
	}

	/** After a lost reply: whether the change that was sent is what is stored now. Reads only. */
	async function readBack(body: ReturnType<typeof replaceBody>, base: VariableDetail, sent: VariableDraft) {
		let read: VariableReadResult | null;
		try {
			read = await readVariableAction({ scope, variable: base.id });
		} catch {
			read = null;
		}
		const check = () => startSave(() => readBack(body, base, sent));
		if (read === null || read.status === "failed") return setNotice({ kind: "unconfirmed", check });
		if (read.status === "gone") {
			noticeFocus.focus();
			return setNotice({ kind: "gone" });
		}
		setUsage(read.usage);
		const verdict = landedReplace(body, base.revision, read.detail);
		if (verdict === "unchanged") return setNotice({ kind: "unchanged" });
		if (verdict === "changed") {
			noticeFocus.focus();
			return setNotice({ kind: "stale", message: STALE_COPY });
		}
		const fresh = editingOf(read.detail, library);
		setEditing(fresh);
		setDraft(current => (sameDraft(current, sent) ? fresh.base : current));
		setNotice({ kind: "landed" });
		leaveIfAsked(sent);
	}

	function save() {
		if (problem) {
			setNotice({ kind: "problem", message: problem });
			problemFocus.focus(problemTarget(problems));
			return guard.stay();
		}
		const sent = draft;
		dropped.current = false;
		const base = loaded;
		const body = replaceBody(sent, references);
		setNotice(null);
		startSave(async () => {
			let result: Awaited<ReturnType<typeof replaceVariableAction>>;
			try {
				result = await replaceVariableAction({ scope, variable: base.id, etag: base.etag, body });
			} catch (error) {
				const cause = causeOf(error);
				// What happened is said on the page, so the question about leaving makes way for it.
				guard.stay();
				if (cause === "unknown") return readBack(body, base, sent);
				return setNotice({ kind: "rejected", message: rejectionCopy(cause, "kept", "Nothing was saved.") });
			}
			if (result.status === "done") {
				const fresh = editingOf(result.detail, library);
				setEditing(fresh);
				// Typing that went on while the save was on its way stays on screen as unsaved.
				setDraft(current => (sameDraft(current, sent) ? fresh.base : current));
				const newer = !dropped.current && !sameDraft(latest.current.draft, sent);
				toast({
					title: `${base.code} is saved`,
					description: newer
						? "Your newer edits are not saved yet."
						: "Forms that already use this variable keep their copy.",
					tone: newer ? "waiting" : "saved"
				});
				// Read now, not when Save was pressed: Keep editing may have been chosen, or more typed, since.
				return leaveIfAsked(sent);
			}
			guard.stay();
			if (result.outcome === "unconfirmed") return readBack(body, base, sent);
			if (result.httpStatus === 412 || result.httpStatus === 404) {
				noticeFocus.focus();
				return setNotice(
					result.httpStatus === 412 ? { kind: "stale", message: result.message } : { kind: "gone" }
				);
			}
			setNotice({
				kind: "refused",
				message: result.message,
				lines: refusalLines(result, { library, projectId, variableId: base.id, sent: body }, variableHref),
				fields: { group: result.fields.group, section: result.fields.section }
			});
		});
	}

	function discard() {
		setDraft(editing.base);
		// A stale copy stays stale without the edits: Reload is still the way on.
		setNotice(current => (current?.kind === "stale" ? current : null));
	}

	function edit(next: VariableDraft) {
		setNotice(current => afterEdit(current, draft, next));
		setDraft(next);
	}

	function reload() {
		setConfirmReload(false);
		startReload(async () => {
			let read: VariableReadResult;
			try {
				read = await readVariableAction({ scope, variable: loaded.id });
			} catch (error) {
				return setNotice({
					kind: "reload-failed",
					message: rejectedWith(error, "read", "Couldn't reload this variable.")
				});
			}
			// Reload goes with the note it was in: focus moves to what replaces it.
			if (read.status === "gone") {
				noticeFocus.focus();
				return setNotice({ kind: "gone" });
			}
			if (read.status === "failed") return setNotice({ kind: "reload-failed", message: read.failure.message });
			// Reload means the latest replaces what was typed here; the dialog asked first when anything was.
			adopt(read.detail);
			setUsage(read.usage);
			setNotice(null);
			problemFocus.focus(FIRST_FIELD);
		});
	}

	function retryUsage() {
		startRetry(async () => {
			await reread();
		});
	}

	const gone = notice?.kind === "gone";
	const stale = notice?.kind === "stale";
	const settings = (
		<Island title="Settings" meta={dirty ? "Unsaved changes" : `Revision ${loaded.revision}`} className="min-w-0">
			{canEdit ? (
				<div ref={problemFocus.ref} className="flex min-w-0 flex-col gap-6">
					<VariableSettings
						draft={draft}
						references={references}
						isNew={false}
						timeZone={timeZone}
						groups={groups}
						problems={problems}
						refused={notice?.kind === "refused" ? notice.fields : undefined}
						onChange={edit}
					/>
					{/* Where the variable came from is a fact, kept as it is by every change. */}
					<FactsList
						labelWidth="max-content"
						className="[&_dd]:[overflow-wrap:anywhere]"
						items={[{ label: "Source", value: loaded.settings.source }]}
					/>
					<div className="flex min-w-0 flex-col gap-4 border-t border-rule pt-6">
						{/* Laid out as if absent; it only gives focus a place to find the way back. */}
						<div ref={noticeFocus.ref} className="contents">
							<NoticeNote
								notice={shownNotice(notice, problem)}
								libraryHref={libraryHref}
								busy={reloading || saving}
								timeZone={timeZone}
								onReload={() => (dirty ? setConfirmReload(true) : reload())}
							/>
						</div>
						{dirty && (
							<>
								<p className="type-small text-ink-2">{EDIT_NOTE}</p>
								<div className="flex flex-wrap items-center gap-3">
									{!gone && !stale && (
										<Button
											variant="primary"
											icon="check"
											busy={saving}
											busyLabel="Saving"
											onClick={save}>
											Save
										</Button>
									)}
									<Button variant="outline" icon="undo-2" onClick={discard}>
										Discard
									</Button>
								</div>
							</>
						)}
						{/* Hidden while stale: a delete names the revision this page holds, which is no longer the latest. */}
						{!dirty && !gone && !stale && (
							<DeleteVariableDialog
								scope={scope}
								detail={loaded}
								usage={usage}
								library={library}
								projectId={projectId}
								libraryHref={libraryHref}
								variableHref={variableHref}
								onReread={() => reread("dialog")}
								onDeleted={() => {
									toast({
										title: `${loaded.code} is deleted`,
										description: "Forms that used it keep their copy.",
										tone: "saved"
									});
									// Gone elsewhere meanwhile (the browser's Back button): that page is not taken away.
									if (here.current) guard.go(libraryHref);
								}}
								onGone={() => {
									setNotice({ kind: "gone" });
									noticeFocus.focus();
								}}
							/>
						)}
						{/* While stale only Reload brings Delete back, and the stale note already says so. */}
						{dirty && !gone && !stale && (
							<p className="type-small text-ink-2">
								Save or discard your changes to delete this variable.
							</p>
						)}
					</div>
				</div>
			) : (
				<ReadOnlySettings variable={loaded} library={library} />
			)}
		</Island>
	);

	return (
		<>
			<div className={GRID}>
				{settings}
				<ObserversColumn
					draft={canEdit ? draft : editing.base}
					references={references}
					library={library}
					title={loaded.code}
					placeName={placeOf(loaded, library, placeName)}
					versionLabel={`${loaded.code} · revision ${loaded.revision}`}
					captureInstant={captureInstant}
					observer={observer}
				/>
				<VariableUsagePanel
					usage={usage}
					reach={reach}
					scope={scope.kind}
					level={loaded.level}
					library={library}
					variableHref={variableHref}
					onRetry={retryUsage}
					retrying={retrying}
				/>
			</div>

			<Dialog
				open={guard.leavingTo !== null}
				onOpenChange={open => {
					if (!open) guard.stay();
				}}
				title="Save your changes first?"
				description="This variable has edits that are not saved. If you leave without saving, they are lost and the library keeps the saved version."
				footer={
					<>
						<DialogClose asChild>
							<Button variant="outline">Keep editing</Button>
						</DialogClose>
						<Button
							variant="outline"
							icon="arrow-right"
							onClick={() => {
								dropped.current = true;
								setDraft(editing.base);
								guard.leave();
							}}>
							Leave without saving
						</Button>
						{/* Hidden rather than disabled while saving could not succeed. */}
						{!problem && !gone && !stale && (
							<Button variant="ink" icon="check" busy={saving} busyLabel="Saving" onClick={save}>
								Save and leave
							</Button>
						)}
					</>
				}
			/>

			<Dialog
				open={confirmReload}
				onOpenChange={setConfirmReload}
				title="Reload without your edits?"
				description="The latest version replaces what you typed here."
				footer={
					<>
						<DialogClose asChild>
							<Button variant="outline">Keep editing</Button>
						</DialogClose>
						<Button variant="ink" icon="refresh-cw" busy={reloading} busyLabel="Reloading" onClick={reload}>
							Reload
						</Button>
					</>
				}
			/>
		</>
	);
}

/* ── A new variable ───────────────────────────────────────────────────────── */

/**
 * The code another variable already holds in the library a new one would join, said as the API's refusal says
 * it. Checked as the person types; the API stays the judge (409 `library_code_conflict`).
 */
function takenCode(library: Library, destination: Destination | null, code: string): string | null {
	if (!destination || code === "") return null;
	const taken = library.variables.some(
		({ variable }) =>
			variable.level === destination.level &&
			variable.code === code &&
			(destination.level !== "site" || variable.site_id?.toLowerCase() === destination.siteId.toLowerCase())
	);
	return taken
		? `${code} is already a code in the ${LEVEL_LABEL[destination.level]} library. Choose another code.`
		: null;
}

function CreateVariable({
	scope,
	library,
	projectId,
	libraryHref,
	variablesHref,
	placeName,
	timeZone,
	captureInstant,
	observer,
	destinations,
	initialDestination
}: Common & Extract<VariableScreenProps, { mode: "create" }>) {
	const toast = useToast();
	const [destination, setDestination] = useState<Destination | null>(initialDestination);
	const [draft, setDraft] = useState<VariableDraft>(blankDraft);
	const [attempted, setAttempted] = useState(false);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [added, setAdded] = useState<readonly Added[]>([]);
	// A save whose reply was lost, until a later one is confirmed: whatever the page says next, it may be there.
	const [unsure, setUnsure] = useState(false);
	const [saving, startSave] = useTransition();
	const router = useRouter();
	const blank = useMemo(blankDraft, []);
	const dirty = !sameDraft(draft, blank);
	const guard = useLeaveGuard(dirty);
	const references = useMemo(() => referencesFor(library, destination, null), [library, destination]);
	const taken = takenCode(library, destination, draft.question.code);
	const problems = useMemo(() => {
		const found = draftProblems(draft, references, true);
		return taken && !found.code ? { ...found, code: taken } : found;
	}, [draft, references, taken]);
	const groups = useMemo(() => libraryGroups(library.variables).map(group => group.name), [library]);
	const variableHref = (id: string) => `${variablesHref}/${id}`;
	const chosen = destinations.find(option => destination && option.value === destinationValue(destination));
	const problemFocus = useFocusAfter(INVALID);
	const lastUnconfirmed =
		saving || notice?.kind === "unconfirmed" || notice?.kind === "not-found" || notice?.kind === "candidate";
	// What leaving loses. A save not confirmed may have added a variable, so it never says nothing was added then.
	const leavingLoses = [
		added.length > 0 ? "What you typed after you saved is lost." : "What you typed is lost.",
		...added.map(({ code, level }) => `${code} stays in the ${level} library.`),
		lastUnconfirmed || unsure
			? `${PRODUCT_NAME} has not confirmed ${lastUnconfirmed ? "the last" : "an earlier"} save, so check the Library page before you add this variable again.`
			: added.length === 0 && "Nothing is added to the library."
	]
		.filter(Boolean)
		.join(" ");
	// A save that answers after the person has left this page does not take them back to it.
	const here = useHere();
	// What is on screen when a save answers: more may have been typed while it was on its way.
	const latest = useRef(draft);
	useEffect(() => {
		latest.current = draft;
	});

	function edit(next: VariableDraft) {
		setNotice(current => afterEdit(current, draft, next));
		setDraft(next);
	}

	/** Opens a variable's own page. What was typed since it was sent is asked about first, as for any way off this page. */
	function open(id: string, sent: VariableDraft) {
		if (sameDraft(draft, sent)) guard.go(variableHref(id));
		else guardedPush(router, variableHref(id));
	}

	/** After a lost reply: the library read again, and any variable on that level with that code, for the person to check. */
	async function inspect(item: CreateItem, sent: VariableDraft) {
		const check = () => startSave(() => inspect(item, sent));
		setUnsure(true);
		let read: Awaited<ReturnType<typeof readLibraryAction>>;
		try {
			read = await readLibraryAction({ scope });
		} catch {
			return setNotice({ kind: "unconfirmed", check });
		}
		if (read.status !== "done") return setNotice({ kind: "unconfirmed", check });
		const [candidate] = createCandidates(read.library, [item]);
		if (candidate?.entry)
			return setNotice({ kind: "candidate", entry: candidate.entry, library: read.library, sent });
		setNotice({
			kind: "not-found",
			check,
			message: `${PRODUCT_NAME} could not confirm the save. No variable with code ${item.code} is in the ${LEVEL_LABEL[item.level]} library yet. Check again before you save again.`
		});
	}

	function submit() {
		if (!destination) return;
		const problem = firstProblem(problems);
		if (problem) {
			setAttempted(true);
			problemFocus.focus(problemTarget(problems));
			return setNotice({ kind: "problem", message: problem });
		}
		const where: CreateItem = {
			client_key: "variable",
			level: destination.level,
			...(destination.level === "site" ? { site_id: destination.siteId } : {}),
			code: draft.question.code
		};
		const item = {
			...where,
			group: draft.group.trim(),
			section: draft.section,
			settings: settingsOf(draft, references)
		};
		const sent = draft;
		setNotice(null);
		startSave(async () => {
			let result: Awaited<ReturnType<typeof createVariablesAction>>;
			try {
				result = await createVariablesAction({ scope, items: [item] });
			} catch (error) {
				const cause = causeOf(error);
				if (cause === "unknown") return inspect(where, sent);
				return setNotice({ kind: "rejected", message: rejectionCopy(cause, "kept", "Nothing was saved.") });
			}
			if (result.status === "done") {
				const created = result.created.find(row => row.client_key === "variable");
				if (!created) return inspect(where, sent);
				setUnsure(false);
				toast({ title: `${where.code} is in the ${LEVEL_LABEL[where.level]} library`, tone: "saved" });
				if (!here.current) return;
				if (sameDraft(latest.current, sent)) return guard.go(variableHref(created.variable.id));
				// Leaving would drop what was typed since, so the page says so and offers the way on.
				const { id } = created.variable;
				return setAdded(current => [
					...current,
					{ code: where.code, level: LEVEL_LABEL[where.level], id, sent }
				]);
			}
			if (result.outcome === "unconfirmed") return inspect(where, sent);
			setAttempted(true);
			const fields: RefusedFields = {
				code: result.codeConflict ? result.message : result.fields["items.0.code"],
				group: result.fields["items.0.group"],
				section: result.fields["items.0.section"]
			};
			const lines = refusalLines(
				result,
				{ library, projectId, variableId: "", sent: { items: [item] } },
				variableHref
			);
			problemFocus.focus();
			// A taken code is said beside the code; anything else is said above Save as well.
			if (result.codeConflict && lines.length === 0) return setNotice({ kind: "fields", fields });
			setNotice({ kind: "refused", message: result.message, lines, fields });
		});
	}

	const refused = notice?.kind === "refused" || notice?.kind === "fields" ? notice.fields : undefined;
	const level =
		scope.kind === "organization" ? (
			<FactsList
				labelWidth="max-content"
				items={[
					{
						label: "Level",
						value: `${LEVEL_LABEL.organization}. Every project in this organization can use it.`
					}
				]}
			/>
		) : (
			<div className="flex min-w-0 flex-col">
				{/* Seen above the rows; the group itself is named "Level" for assistive technology. */}
				<p aria-hidden="true" className="mb-2 type-small font-semibold text-ink">
					Level
				</p>
				<RadioRows
					label="Level"
					value={chosen?.value ?? ""}
					onValueChange={value => {
						const option = destinations.find(candidate => candidate.value === value);
						if (!option) return;
						setDestination(option.destination);
						// A taken code was taken in the old level's library; the new one is checked afresh.
						setNotice(current =>
							current?.kind === "fields"
								? null
								: current?.kind === "refused"
									? { ...current, fields: { ...current.fields, code: undefined } }
									: current
						);
					}}
					options={destinations.map(option => ({
						value: option.value,
						label: option.label,
						description: option.description
					}))}
				/>
			</div>
		);

	return (
		<>
			<div
				className={
					destination
						? "grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]"
						: "grid min-w-0 gap-6"
				}>
				<Island title="Settings" meta={dirty ? "Unsaved changes" : undefined} className="min-w-0">
					<div ref={problemFocus.ref} className="flex min-w-0 flex-col gap-6">
						{level}
						{destination ? (
							<>
								<VariableSettings
									draft={draft}
									references={references}
									isNew
									timeZone={timeZone}
									groups={groups}
									// Problems wait for the first Save, except a code the library already has.
									problems={attempted ? problems : taken ? { code: taken } : {}}
									refused={refused}
									onChange={edit}
								/>
								<div className="flex min-w-0 flex-col gap-4 border-t border-rule pt-6">
									{added.map(one => (
										<AddedNote key={one.id} added={one} onOpen={() => open(one.id, one.sent)} />
									))}
									<NoticeNote
										notice={shownNotice(notice, firstProblem(problems))}
										libraryHref={libraryHref}
										timeZone={timeZone}
										busy={saving}
										onOpen={id => notice?.kind === "candidate" && open(id, notice.sent)}
									/>
									<div className="flex flex-wrap items-center gap-3">
										<Button
											variant="primary"
											icon="check"
											busy={saving}
											busyLabel="Saving"
											onClick={submit}>
											Save variable
										</Button>
										<ButtonLink variant="outline" href={libraryHref}>
											Cancel
										</ButtonLink>
									</div>
								</div>
							</>
						) : (
							<p className="type-small text-ink-2">Choose a level to see the rest of the settings.</p>
						)}
					</div>
				</Island>
				{destination && (
					<ObserversColumn
						draft={draft}
						references={references}
						library={library}
						title={draft.question.code || "New variable"}
						placeName={
							destination.level === "site"
								? (library.sites.find(site => site.id === destination.siteId)?.name ?? placeName)
								: placeName
						}
						versionLabel="New variable"
						captureInstant={captureInstant}
						observer={observer}
					/>
				)}
			</div>

			<Dialog
				open={guard.leavingTo !== null}
				onOpenChange={open => {
					if (!open) guard.stay();
				}}
				title="Leave without saving this variable?"
				description={leavingLoses}
				footer={
					<>
						<DialogClose asChild>
							<Button variant="outline">Keep editing</Button>
						</DialogClose>
						<Button variant="outline" icon="arrow-right" onClick={guard.leave}>
							Leave without saving
						</Button>
					</>
				}
			/>
		</>
	);
}
