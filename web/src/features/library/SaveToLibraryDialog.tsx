"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState, useTransition } from "react";

import { Button } from "@/components/contour/Button";
import { Checkbox } from "@/components/contour/Checkbox";
import { Dialog, DialogClose } from "@/components/contour/Dialog";
import { FactsList } from "@/components/contour/FactsList";
import { Field } from "@/components/contour/Field";
import { Icon } from "@/components/contour/Icon";
import { Note } from "@/components/contour/Note";
import { RadioRows } from "@/components/contour/RadioRows";
import { TextInput } from "@/components/contour/TextInput";
import { useToast } from "@/components/contour/Toast";
import { saveProblem } from "@/features/forms/QuestionSettings";
import type { RawDefinition, RawQuestion } from "@/features/forms/raw";
import { guardedPush } from "@/features/shell/navigationGuard";
import { causeOf, rejectionCopy } from "@/lib/action-rejection";
import { PRODUCT_NAME } from "@/lib/brand";
import { clock } from "@/lib/time";

import { createVariablesAction, type CreateVariablesResult } from "./actions";
import { type Destination, destinationsFor, destinationValue } from "./levels";
import { LEVEL_LABEL, levelLabel, libraryGroups } from "./model";
import {
	buildItems,
	type CreatedRow,
	idNow,
	type LostSave,
	PARENT_KEY,
	planSave,
	QUESTION_KEY,
	type SavePlan,
	tagsFromCreated,
	type VariableCreate
} from "./save-plan";
import type { Library, LibraryEntry, LibrarySite, LibraryVariable } from "./schema";
import { codeProblem, groupProblem } from "./settings";
import { type LibraryLoad, retryHelps, SOURCE_CHECKING, variableHref } from "./source";
import type { EditorLibrary } from "./useEditorLibrary";
import { createCandidates, issueText, itemOfPath, libraryNames, type LibraryWriteFailure } from "./write-result";

/**
 * Save to library (LIBRARY-UI.md 5.3, WEB-66): a question in an editable draft becomes a variable in one of
 * the project's libraries, with the one parent its display rule needs when that parent is not in a library
 * yet, in one request that saves both or neither. On success the question (and the parent) gain their source
 * tags, which the next ordinary draft save stores; the variable is in the library either way. A refusal keeps
 * every input. A reply that is lost is never retried and never linked by code: the library is read again and
 * the person inspects what it lists before linking anything.
 */

/** A question to link to the variable just saved as, as the draft editor applies it. */
export type SavedTag = ReturnType<typeof tagsFromCreated>[number];

const DUPLICATE_CODE = "The two variables need different codes.";

/** "Project", "Organization", or "Fall Creek site", as the source line names a library. */
function libraryName(destination: Destination, sites: readonly LibrarySite[]): string {
	if (destination.level !== "site") return LEVEL_LABEL[destination.level];
	const site = sites.find(candidate => candidate.id.toLowerCase() === destination.siteId.toLowerCase());
	return site ? `${site.name} site` : LEVEL_LABEL.site;
}

/** The variable on the destination's own level already holding `code`, said as the API's refusal says it. */
function takenText(library: Library, destination: Destination, code: string): string | null {
	const taken = library.variables.some(
		({ variable }) =>
			variable.code === code &&
			variable.level === destination.level &&
			(destination.level !== "site" || variable.site_id?.toLowerCase() === destination.siteId.toLowerCase())
	);
	return taken
		? `${code} is already a code in the ${LEVEL_LABEL[destination.level]} library. Choose another code.`
		: null;
}

/** Whether a library read has answered: a list that is still being read again has not. */
function settled(load: LibraryLoad): boolean {
	return load.status === "failed" || (load.status === "done" && !load.refreshing);
}

type Fields = { code?: string; parentCode?: string; group?: string; dropRule?: string };
type Refusal = { readonly message: string; readonly lines: readonly string[] };

type Candidate = { readonly client_key: string; readonly entry: LibraryEntry };
type Inspection =
	| { readonly kind: "checking" }
	| { readonly kind: "unchecked" }
	| { readonly kind: "none" }
	| { readonly kind: "partial"; readonly found: readonly Candidate[] }
	| { readonly kind: "found"; readonly found: readonly Candidate[] };

/** What a library read after the lost reply lists on each item's level with exactly its code. */
function inspect(lost: LostSave, load: LibraryLoad): Inspection {
	// Only a read begun after the reply was lost can answer; one already on its way may predate the save.
	if (load === lost.since || !settled(load)) return { kind: "checking" };
	if (load.status !== "done" || load.refreshFailure) return { kind: "unchecked" };
	const candidates = createCandidates(
		load.library,
		lost.items.map(item => ({
			client_key: item.client_key,
			level: item.level,
			code: item.code,
			...(item.site_id ? { site_id: item.site_id } : {})
		}))
	);
	const found = candidates.flatMap(({ client_key, entry }) => (entry ? [{ client_key, entry }] : []));
	if (found.length === 0) return { kind: "none" };
	return { kind: found.length < candidates.length ? "partial" : "found", found };
}

/** The fields as they were when a lost save was sent. */
function sentInputs(lost: LostSave | null) {
	if (!lost) return null;
	const { items, plan } = lost;
	const own = items.find(item => item.client_key === QUESTION_KEY);
	const pair = items.find(item => item.client_key === PARENT_KEY);
	return {
		level: destinationValue(plan.destination),
		group: own?.group,
		code: own?.code,
		parentCode: pair?.code,
		keepParent: plan.kind !== "parent" || pair !== undefined,
		// Ticking the box is the only way a save is sent with either of these in its way.
		dropRule: plan.kind === "first" || plan.kind === "column"
	};
}

export type SaveToLibraryProps = {
	org: string;
	project: string;
	/** The draft as the editor holds it now, for the question's parents. */
	raw: RawDefinition;
	question: RawQuestion;
	/** The editor's one library read, shared with "Add from library" and the source lines. */
	library: Pick<EditorLibrary, "load" | "ensure" | "refresh">;
	/** An owner or admin of the organization, who may also save to its Organization library. */
	canManageOrganization: boolean;
	/** The project's time zone, for when a variable found after a lost reply was added. */
	timeZone: string;
	/**
	 * This question's save whose reply was lost, kept by the editor: choosing another question takes this dialog
	 * away, and the variable may be in the library all the same.
	 */
	lost: LostSave | null;
	onLost: (lost: LostSave | null) => void;
	/**
	 * Links the saved questions to their new variables (`variables`, as created); the draft is unsaved until its
	 * next save.
	 */
	onSaved: (tags: readonly SavedTag[], variables: readonly LibraryVariable[]) => void;
	/** Where focus goes once a save has linked the question, which takes this trigger away: its source line. */
	focusAfterSave?: () => void;
};

export function SaveToLibraryDialog({
	org,
	project,
	raw,
	question,
	library,
	canManageOrganization,
	timeZone,
	lost,
	onLost,
	onSaved,
	focusAfterSave
}: SaveToLibraryProps) {
	const ids = useId();
	const router = useRouter();
	const toast = useToast();
	const [open, setOpen] = useState(false);
	// Back on a question whose save is still to be checked, the dialog shows what that save sent.
	const [initial] = useState(() => sentInputs(lost));
	const [level, setLevel] = useState(initial?.level ?? "project");
	const [group, setGroup] = useState(initial?.group ?? "");
	const [code, setCode] = useState(initial?.code ?? question.code);
	// Null keeps the parent's own code, whichever parent the plan names.
	const [parentCode, setParentCode] = useState<string | null>(initial?.parentCode ?? null);
	const [keepParent, setKeepParent] = useState(initial?.keepParent ?? true);
	const [dropRule, setDropRule] = useState(initial?.dropRule ?? false);
	const [errors, setErrors] = useState<Fields>({});
	const [refusal, setRefusal] = useState<Refusal | null>(null);
	const [parentIssues, setParentIssues] = useState<readonly string[]>([]);
	const [, start] = useTransition();
	// This save is on its way. Not the transition's own flag, which React keeps true until every other action on
	// the page (Save draft) has answered as well.
	const [sending, setSending] = useState(false);
	const saved = useRef(false);
	// The read on screen when an answer arrives; an answer is awaited past the render that sent it.
	const loadNow = useRef(library.load);
	useEffect(() => {
		loadNow.current = library.load;
	}, [library.load]);
	// Focus that must wait for the next render: an offer, a note or a radio that only now appears.
	const focusNext = useRef<(() => void) | null>(null);
	useEffect(() => {
		const next = focusNext.current;
		focusNext.current = null;
		next?.();
	});
	const levelGroup = useRef<HTMLDivElement>(null);

	const formId = `${ids}-form`;
	const groupId = `${ids}-group`;
	const groupsId = `${ids}-groups`;
	const codeId = `${ids}-code`;
	const columnId = `${ids}-column`;
	const parentCodeId = `${ids}-parent-code`;
	const keepId = `${ids}-keep`;
	const dropId = `${ids}-drop`;
	const offerId = `${ids}-offer`;
	const noteId = `${ids}-note`;

	const load = library.load;
	const read = load.status === "done" ? load.library : null;
	const sites = read?.sites ?? [];
	const options = destinationsFor({ scope: "project", sites, canManageOrganization });
	const option = options.find(candidate => candidate.value === level) ?? options[0];
	const destination = option.destination;
	const plan = read ? planSave(raw, question.id, read, destination) : null;
	const parent = plan?.kind === "parent" ? plan.parent : null;
	const sendsParent = plan?.kind === "parent" && (plan.required || keepParent);
	const parentCodeValue = parentCode ?? parent?.code ?? "";
	const name = question.label.trim() || question.code;
	const inspection = lost ? inspect(lost, load) : null;

	const taken = (value: string) => (read ? takenText(read, destination, value) : null);
	const localCode = codeProblem(code) ?? taken(code);
	const localParentCode = sendsParent
		? (codeProblem(parentCodeValue) ?? taken(parentCodeValue) ?? (parentCodeValue === code ? DUPLICATE_CODE : null))
		: null;
	const codeError = errors.code ?? localCode ?? undefined;
	const parentCodeError = sendsParent ? (errors.parentCode ?? localParentCode ?? undefined) : undefined;

	// What stops anything being sent at any level, said once instead of offering a button that cannot act.
	const unsendable = !plan
		? read
			? "This question's display rule names a question this form does not have. Fix the rule first."
			: null
		: (() => {
				const own = saveProblem(question);
				if (own) return `Fix this question first. ${own}`;
				const parentOwn = sendsParent && parent ? saveProblem(parent) : null;
				return parentOwn ? `Fix ${parent?.label} first. ${parentOwn}` : null;
			})();
	const sendable =
		plan !== null &&
		plan.kind !== "unchecked" &&
		unsendable === null &&
		!((plan.kind === "first" || plan.kind === "column") && !plan.withoutRule) &&
		!(plan.kind === "lower" && plan.offer === null) &&
		inspection?.kind !== "checking";

	function focusId(id: string) {
		focusNext.current = () => document.getElementById(id)?.focus();
	}

	function reset() {
		setLevel("project");
		setGroup("");
		setCode(question.code);
		setParentCode(null);
		setKeepParent(true);
		setDropRule(false);
		setErrors({});
		setRefusal(null);
		setParentIssues([]);
		saved.current = false;
	}

	function changeOpen(next: boolean) {
		// A request on its way is answered here, so the dialog waits for it.
		if (!next && sending) return;
		if (next) {
			// A save whose reply was lost stays open to inspect and link: reopening never forgets it, since the
			// variable may be in the library and only "Link the question" may tag this question to it.
			if (!lost) reset();
			library.ensure({ retry: true });
		}
		setOpen(next);
	}

	function clear(field: keyof Fields) {
		setErrors(current => {
			if (!(field in current)) return current;
			const next = { ...current };
			delete next[field];
			return next;
		});
	}

	function takeOffer(offer: Destination) {
		setLevel(destinationValue(offer));
		// The offer goes once the level suits; the chosen row takes focus instead.
		focusNext.current = () =>
			levelGroup.current?.querySelector<HTMLElement>('[role="radio"][data-state="checked"]')?.focus();
	}

	/** Links the saved questions, closes, and says where the variable is. */
	function finish(
		created: readonly (CreatedRow & { readonly variable: LibraryVariable })[],
		sent: SavePlan,
		ids: LostSave["ids"] = new Map()
	) {
		const asSent = new Map(
			[sent.question, ...(sent.kind === "parent" ? [sent.parent] : [])].map(item => [item.id, item])
		);
		// A lost reply can be linked after the dialog was closed and the question changed: that copy is edited.
		const tags = tagsFromCreated(created, sent).flatMap(tag => {
			const questionId = idNow(ids, tag.questionId);
			// Removed from the form since: its variable stays in the library, with no question here to link.
			if (questionId === null) return [];
			const now = raw.questions.find(candidate => candidate.id === questionId);
			const same = JSON.stringify(now) === JSON.stringify(asSent.get(tag.questionId));
			return [same ? tag : { questionId, source: { ...tag.source, edited: true } }];
		});
		const main = created.find(row => row.client_key === QUESTION_KEY)?.variable;
		const pair = created.find(row => row.client_key === PARENT_KEY)?.variable;
		saved.current = true;
		onLost(null);
		setOpen(false);
		onSaved(
			tags,
			created.map(row => row.variable)
		);
		if (!main) return;
		const where = libraryName(sent.destination, sites);
		const href = variableHref(org, project, main.id);
		toast({
			title: pair
				? `${main.code} and ${pair.code} are in the ${where} library`
				: `${main.code} is in the ${where} library`,
			description:
				tags.length > 1
					? "Save the draft to keep their source tags. The variables stay in the library either way."
					: pair
						? "Save the draft to keep its source tag. The variables stay in the library either way."
						: "Save the draft to keep its source tag. The variable stays in the library either way.",
			tone: "saved",
			action: {
				label: `Open ${main.code}`,
				// Through the page's leave guard: the draft is unsaved now, so leaving asks first.
				onClick: () => guardedPush(router, href),
				altText: `The source line in Question settings links to ${main.code}.`
			}
		});
	}

	/** A refusal, each part beside what it is about; nothing was saved and every input stays. */
	function refuse(failure: LibraryWriteFailure, items: readonly VariableCreate[]) {
		const keyAt = (index: number | null) => (index === null ? null : (items[index]?.client_key ?? null));
		const codeField = (key: string | null): keyof Fields => (key === PARENT_KEY ? "parentCode" : "code");
		const next: Fields = {};
		const lines: string[] = [];
		const parentLines: string[] = [];
		let inline = false;
		const conflict = failure.codeConflict;
		const holder = conflict ? items.find(item => item.code === conflict.code) : undefined;
		if (holder) {
			next[codeField(holder.client_key)] = failure.message;
			inline = true;
		}
		for (const [path, text] of Object.entries(failure.fields)) {
			const [head, index, field] = path.split(".");
			if (head === "items" && field === "code") next[codeField(keyAt(Number(index)))] = text;
			else if (path === "group" || field === "group") next.group = text;
		}
		const names = libraryNames(read);
		for (const issue of failure.issues) {
			const text = issueText(issue, names, { items });
			// The later of the two code fields, as the dialog lists them.
			if (issue.kind === "duplicate_variable") next[items.length > 1 ? "parentCode" : "code"] = text;
			else if (keyAt(itemOfPath(issue.path)) === PARENT_KEY) parentLines.push(text);
			else lines.push(text);
		}
		setErrors(next);
		setParentIssues(parentLines);
		const noted = !inline || lines.length > 0 || parentLines.length > 0;
		setRefusal(noted ? { message: failure.message, lines } : null);
		focusId(next.group ? groupId : next.code ? codeId : next.parentCode ? parentCodeId : noteId);
	}

	/** The reply never arrived: read the library again before saying anything about what landed. */
	function check(items: readonly VariableCreate[], sent: SavePlan) {
		onLost({ items, plan: sent, since: loadNow.current, ids: new Map() });
		library.refresh();
		focusId(noteId);
	}

	function checkAgain() {
		if (!lost) return;
		onLost({ ...lost, since: loadNow.current });
		library.refresh();
	}

	function send(items: readonly VariableCreate[], sent: SavePlan) {
		// An earlier lost save is kept until this one goes through: refused, the earlier may still be the one there.
		setSending(true);
		setRefusal(null);
		setParentIssues([]);
		start(async () => {
			let result: CreateVariablesResult;
			try {
				result = await createVariablesAction({
					scope: { kind: "project", org, project },
					items: items.map(({ site_id, ...item }) => ({ ...item, ...(site_id ? { site_id } : {}) }))
				});
			} catch (error) {
				setSending(false);
				// Known not to have run: say so and keep everything. Otherwise it may have landed.
				const cause = causeOf(error);
				if (cause === "unknown") return check(items, sent);
				setRefusal({ message: rejectionCopy(cause, "kept", "Nothing was saved."), lines: [] });
				focusId(noteId);
				return;
			}
			setSending(false);
			if (result.status === "done") return finish(result.created, sent);
			if (result.outcome === "unconfirmed") return check(items, sent);
			refuse(result, items);
			// A code just taken may be the lost save's own, arrived since the library was last read.
			const code = result.codeConflict?.code;
			if (code !== undefined && lost?.items.some(item => item.code === code)) checkAgain();
		});
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		if (sending || !plan || !sendable) return;
		if (plan.kind === "lower") {
			// The offer is already on screen and nothing re-renders, so it takes focus now.
			document.getElementById(offerId)?.focus();
			return;
		}
		const next: Fields = {};
		const groupError = groupProblem(group);
		if (groupError) next.group = groupError;
		if (plan.kind === "first" && !dropRule)
			next.dropRule = `Save ${plan.first.label} first, or tick this to save the question without its display rule.`;
		if (plan.kind === "column" && !dropRule)
			next.dropRule =
				"Give each its own data column first, or tick this to save the question without its display rule.";
		setErrors(next);
		// The first problem in the order the fields are asked.
		const first = next.group
			? groupId
			: localCode
				? codeId
				: localParentCode
					? parentCodeId
					: next.dropRule
						? dropId
						: null;
		if (first) {
			focusId(first);
			return;
		}
		const items = buildItems(plan, {
			code,
			parentCode: parentCodeValue,
			group,
			withRule: plan.kind === "first" || plan.kind === "column" ? !dropRule : keepParent
		});
		if (items) send(items, plan);
	}

	function link(found: readonly Candidate[]) {
		if (!lost) return;
		// Only now, on the person's word, using the revision the read lists.
		finish(
			found.map(({ client_key, entry }) => ({ client_key, variable: entry.variable })),
			lost.plan,
			lost.ids
		);
	}

	const labelOf = (key: string) =>
		key === PARENT_KEY && lost?.plan.kind === "parent" ? lost.plan.parent.label : question.label;

	function candidateCard({ client_key, entry }: Candidate, titled: boolean) {
		const { variable } = entry;
		const added = variable.created_at ? clock(timeZone).dayTime(variable.created_at) : "";
		return (
			<div key={client_key} className="flex flex-col gap-2">
				{titled && (
					<p className="type-small font-semibold text-ink">
						{client_key === PARENT_KEY ? `For ${labelOf(client_key)}` : "For this question"}
					</p>
				)}
				<FactsList
					labelWidth="max-content"
					className="[&_dd]:[overflow-wrap:anywhere]"
					items={[
						{ label: "Code", value: variable.code, mono: true },
						{ label: "Name", value: variable.settings.label },
						{ label: "Data column", value: variable.settings.exportColumn, mono: true },
						{ label: "Level", value: levelLabel(variable, sites) },
						{ label: "Revision", value: String(variable.revision), mono: true },
						...(added ? [{ label: "Added", value: added }] : [])
					]}
				/>
			</div>
		);
	}

	function lostNote(): ReactNode {
		if (!lost || !inspection) return null;
		const unconfirmed = `${PRODUCT_NAME} could not confirm the save.`;
		const again = (
			<Button variant="ink" icon="refresh-cw" onClick={checkAgain}>
				Check again
			</Button>
		);
		const codes = lost.items.map(item => item.code).join(" or ");
		const where = libraryName(lost.plan.destination, sites);
		switch (inspection.kind) {
			case "checking":
				return (
					<Note tone="waiting" title={unconfirmed}>
						{SOURCE_CHECKING}
					</Note>
				);
			case "unchecked":
				return (
					<Note tone="attention" title={unconfirmed}>
						<span className="block">
							{"Couldn't check the library either. Check again before you save again."}
						</span>
						<span className="mt-3 block">{again}</span>
					</Note>
				);
			case "none":
				return (
					<Note tone="attention" title={unconfirmed}>
						<span className="block">
							No variable with code {codes} is in the {where} library yet. Check again before you save
							again.
						</span>
						<span className="mt-3 block">{again}</span>
					</Note>
				);
			case "partial":
				return (
					<Note tone="attention" title={unconfirmed}>
						<span className="block">
							Only one of the two variables is in the library. Check the Library page before you save
							again.
						</span>
						<span className="mt-3 flex flex-col gap-4">
							{inspection.found.map(candidate => candidateCard(candidate, true))}
						</span>
						<span className="mt-3 block">{again}</span>
					</Note>
				);
			case "found": {
				const [one, other] = inspection.found;
				const byKey = (key: string) => inspection.found.find(candidate => candidate.client_key === key);
				const mainCode = byKey(QUESTION_KEY)?.entry.variable.code ?? one.entry.variable.code;
				// A parent removed from the form since has nothing here to link.
				const pairCode =
					lost.plan.kind === "parent" && idNow(lost.ids, lost.plan.parent.id) !== null
						? byKey(PARENT_KEY)?.entry.variable.code
						: undefined;
				return (
					<Note tone="attention" title={unconfirmed}>
						<span className="block">
							{other
								? "Variables with these codes are in the library. Check they are the ones you saved before you use them."
								: "A variable with this code is in the library. Check it is the one you saved before you use it."}
						</span>
						<span className="mt-3 flex flex-col gap-4">
							{inspection.found.map(candidate => candidateCard(candidate, Boolean(other)))}
						</span>
						<span className="mt-3 flex flex-wrap gap-3">
							<Button variant="ink" icon="link" onClick={() => link(inspection.found)}>
								{pairCode
									? `Link both questions to ${mainCode} and ${pairCode}`
									: `Link the question to ${mainCode}`}
							</Button>
							{again}
						</span>
					</Note>
				);
			}
		}
	}

	function parentBlock(): ReactNode {
		if (!plan) return null;
		const parentCodeField = (label: string) => (
			<Field
				label={`Code for ${label}`}
				htmlFor={parentCodeId}
				hint={parentCodeError ? undefined : "Not editable after first save."}
				error={parentCodeError}>
				<TextInput
					className="font-mono"
					value={parentCodeValue}
					autoComplete="off"
					spellCheck={false}
					onChange={event => {
						setParentCode(event.target.value);
						clear("parentCode");
					}}
				/>
			</Field>
		);
		const issues = parentIssues.length > 0 && (
			<div className="flex flex-col gap-1">
				{parentIssues.map(line => (
					<p key={line} className="type-small font-semibold text-attention">
						{line}
					</p>
				))}
			</div>
		);
		if (plan.kind === "parent") {
			const label = plan.parent.label;
			return (
				<div className="flex flex-col gap-4 border-t border-rule pt-5">
					{plan.required ? (
						<p className="type-body text-ink">
							Its answers follow {label}, so {label} is saved with it.
						</p>
					) : (
						<>
							<Checkbox
								id={keepId}
								checked={keepParent}
								onCheckedChange={checked => {
									setKeepParent(checked);
									setParentIssues([]);
								}}>
								Also save {label}, which this question&apos;s display rule needs
							</Checkbox>
							<p aria-live="polite" className="type-small text-ink-2 empty:hidden">
								{keepParent ? null : "This question will be saved without its display rule."}
							</p>
						</>
					)}
					{sendsParent && parentCodeField(label)}
					{sendsParent && issues}
				</div>
			);
		}
		// Giving up the display rule is the one way past a parent that is not saved or a shared data column.
		const dropRuleBox = (
			<>
				<Checkbox
					id={dropId}
					checked={dropRule}
					onCheckedChange={checked => {
						setDropRule(checked);
						clear("dropRule");
					}}>
					Save this question without its display rule
				</Checkbox>
				<p aria-live="polite" className="type-small empty:hidden">
					{errors.dropRule && (
						<span className="inline-flex items-start gap-1.5 font-semibold text-attention">
							<Icon name="triangle-alert" size={16} className="mt-0.5 shrink-0" />
							<span>{errors.dropRule}</span>
						</span>
					)}
				</p>
			</>
		);
		if (plan.kind === "first") {
			const followed = raw.questions.find(candidate => candidate.id === question.dynamicFrom?.question);
			return (
				<div className="flex flex-col gap-3 border-t border-rule pt-5">
					<p className="type-body font-semibold text-ink">Save {plan.first.label} to the library first</p>
					{plan.withoutRule ? (
						dropRuleBox
					) : (
						<p className="type-body text-ink">
							Its answers follow {followed?.label ?? plan.first.label}, so it cannot be saved without it.
						</p>
					)}
				</div>
			);
		}
		if (plan.kind === "column")
			return (
				<div className="flex flex-col gap-3 border-t border-rule pt-5">
					<Note tone="attention" live="polite">
						{plan.reason}
					</Note>
					{plan.withoutRule && dropRuleBox}
				</div>
			);
		return null;
	}

	function lowerNote(): ReactNode {
		if (plan?.kind !== "lower") return null;
		const { variable, offer } = plan;
		// Only a Project or Site parent can be too low: Universal and Organization ones suit every library.
		const where =
			variable.level === "site"
				? libraryName({ level: "site", siteId: variable.site_id ?? "" }, sites)
				: LEVEL_LABEL[variable.level];
		const offerLabel = offer ? options.find(candidate => candidate.value === destinationValue(offer))?.label : null;
		return (
			<Note tone="attention" live="polite">
				<span className="block">
					{offer
						? `${plan.parent.label} is in the ${where} library, so this question can only be saved to that level or a lower one.`
						: "Its display rule uses variables from two different sites, so it cannot be saved to one library."}
				</span>
				{offer && offerLabel && (
					<span className="mt-3 block">
						<Button id={offerId} variant="ink" onClick={() => takeOffer(offer)}>
							Use {offerLabel}
						</Button>
					</span>
				)}
			</Note>
		);
	}

	function body(): ReactNode {
		if (load.status === "failed")
			return (
				<Note tone="attention" live="polite" title="Couldn't check the library.">
					<span className="block">{load.failure.message}</span>
					{retryHelps(load.failure) && (
						<span className="mt-3 block">
							<Button variant="ink" icon="refresh-cw" onClick={library.refresh}>
								Try again
							</Button>
						</span>
					)}
				</Note>
			);
		if (!read)
			return (
				<p role="status" className="type-body text-ink-2">
					{SOURCE_CHECKING}
				</p>
			);
		const groups = libraryGroups(read.variables);
		return (
			<form id={formId} noValidate onSubmit={submit} className="flex flex-col gap-5">
				{/* Problems announce themselves where they appear; focus moves here when one is new. */}
				<div
					id={noteId}
					tabIndex={-1}
					aria-live="polite"
					className="flex flex-col gap-3 rounded-note empty:hidden">
					{/* What an earlier save may have left is not offered for linking while this one is on its way. */}
					{!sending && lostNote()}
					{refusal && (
						<Note tone="attention" title={refusal.message}>
							{refusal.lines.map(line => (
								<span key={line} className="mt-1 block">
									{line}
								</span>
							))}
						</Note>
					)}
					{unsendable && <Note tone="attention">{unsendable}</Note>}
				</div>
				<div ref={levelGroup} className="flex flex-col">
					<p aria-hidden="true" className="mb-2 type-small font-semibold text-ink">
						Level
					</p>
					<RadioRows
						label="Level"
						name={`${ids}-level`}
						value={option.value}
						onValueChange={value => {
							setLevel(value);
							setErrors({});
							setRefusal(null);
						}}
						options={options.map(({ value, label, description }) => ({ value, label, description }))}
					/>
				</div>
				{lowerNote()}
				<Field
					label="Group"
					htmlFor={groupId}
					hint={errors.group ? undefined : "Pick a group or type a new one."}
					error={errors.group}>
					<TextInput
						list={groupsId}
						value={group}
						autoComplete="off"
						onChange={event => {
							setGroup(event.target.value);
							clear("group");
						}}
					/>
				</Field>
				<datalist id={groupsId}>
					{groups.map(entry => (
						<option key={entry.slug} value={entry.name} />
					))}
				</datalist>
				<Field
					label="Code"
					htmlFor={codeId}
					hint={codeError ? undefined : "Not editable after first save."}
					error={codeError}>
					<TextInput
						className="font-mono"
						value={code}
						autoComplete="off"
						spellCheck={false}
						onChange={event => {
							setCode(event.target.value);
							clear("code");
						}}
					/>
				</Field>
				<Field label="Data column" htmlFor={columnId} hint="The question's ID. It is shown, not asked.">
					<TextInput className="font-mono" value={question.id} readOnly />
				</Field>
				{parentBlock()}
			</form>
		);
	}

	return (
		<Dialog
			open={open}
			onOpenChange={changeOpen}
			size="md"
			title={`Save ${name} to the library`}
			description="Other forms can then add it from the library. This form keeps the question as it is."
			trigger={
				<Button variant="outline" icon="book-open">
					Save to library
				</Button>
			}
			onCloseAutoFocus={event => {
				// After a save the question is linked and this trigger is gone; Cancel returns to it as usual.
				if (!saved.current) return;
				saved.current = false;
				event.preventDefault();
				focusAfterSave?.();
			}}
			footer={
				<>
					<DialogClose asChild>
						<Button variant="outline">Cancel</Button>
					</DialogClose>
					{read && sendable && (
						<Button
							type="submit"
							form={formId}
							variant="primary"
							icon="book-open"
							busy={sending}
							busyLabel="Saving…">
							Save to library
						</Button>
					)}
				</>
			}>
			{body()}
		</Dialog>
	);
}
