"use client";

import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { Mono } from "@/components/contour/Mono";
import { ToastProvider } from "@/components/contour/Toast";
import type { RawDefinition, RawQuestion } from "@/features/forms/raw";
import {
	blankDraft,
	type CreateItem,
	draftOf,
	levelChoices,
	saveRefusal,
	type VariableDraft
} from "@/features/library/authoring";
import { type LostSave, lostSaveOf, savedTag, withLostSave } from "@/features/library/save-to-library";
import { type CreateOutcome, SaveToLibraryDialog } from "@/features/library/SaveToLibraryDialog";
import type { LibraryVariable } from "@/features/library/schema";
import type { LibraryOnScreen } from "@/features/library/source";
import { VariableEditor, type VariableSaveOutcome } from "@/features/library/VariableEditor";
import type { LibrarySource } from "@/lib/forms";

import { SPECIMEN_LIBRARY } from "../library-panel/specimens";
import type { SpecimenAnswer } from "./answers";

/** How long a made-up answer takes, so the busy state can be seen. */
const ANSWER_MS = 400;
const wait = () => new Promise(resolve => window.setTimeout(resolve, ANSWER_MS));
const NEW_ID = "7e750000-0000-4000-8000-000000000500";
const NEW_PARENT_ID = "7e750000-0000-4000-8000-000000000501";

const VARIABLES: readonly LibraryVariable[] = SPECIMEN_LIBRARY.variables.map(entry => entry.variable);
const BY_CODE = new Map(VARIABLES.map(variable => [variable.code, variable]));

/** The made-up variable a save "returns": the draft's settings under a new identity. */
function savedVariable(draft: VariableDraft, id: string): LibraryVariable {
	const known = VARIABLES.find(variable => variable.id === draft.question.id);
	return {
		id: known?.id ?? id,
		level: draft.level,
		organization_id: SPECIMEN_LIBRARY.context.organization_id,
		project_id: SPECIMEN_LIBRARY.context.project_id ?? null,
		site_id: draft.siteId,
		code: draft.code,
		group: draft.group,
		section: draft.section,
		revision: (known?.revision ?? 0) + 1,
		settings: {
			...known?.settings,
			label: draft.question.label,
			exportColumn: draft.question.exportColumn ?? "",
			kind: draft.question.kind,
			source: draft.question.source
		}
	};
}

function editorAnswer(
	answer: SpecimenAnswer,
	draft: VariableDraft,
	byId: ReadonlyMap<string, LibraryVariable>
): VariableSaveOutcome {
	switch (answer) {
		case "stale":
			return { status: "stale" };
		case "conflict": {
			const climb = BY_CODE.get("ClimbHeight1");
			return {
				status: "refused",
				refusal: saveRefusal(
					{
						code: "library_dependency_conflict",
						issues: [
							{
								kind: "option_missing",
								path: ["settings", "options"],
								variable_ids: climb ? [climb.id] : [],
								option_code: "yes"
							}
						],
						blockers: {
							variables: climb
								? [
										{
											id: climb.id,
											code: climb.code,
											label: climb.settings.label,
											level: climb.level,
											organization_id: null,
											project_id: null,
											site_id: null
										}
									]
								: [],
							templates: []
						}
					},
					byId
				)
			};
		}
		case "code-taken":
			return {
				status: "refused",
				refusal: saveRefusal(
					{
						code: "library_code_conflict",
						taken: { code: draft.code, level: draft.level, existing_variable_id: NEW_ID }
					},
					byId
				)
			};
		case "lost":
			throw new TypeError("Failed to fetch");
		default:
			return { status: "saved", variable: savedVariable(draft, NEW_ID) };
	}
}

/** A made-up draft: a custom question whose display rule needs another custom question, and a copy of PlayType1. */
function specimenForm(): RawDefinition {
	const play = BY_CODE.get("PlayType1");
	const kind: RawQuestion = {
		id: "bench_use",
		code: "bench_use",
		exportColumn: "bench_use",
		act: "Setting",
		label: "Bench in use",
		kind: "one",
		options: [
			{ code: "yes", label: "Yes" },
			{ code: "no", label: "No" }
		],
		source: "Added in Activity Mapper — no workbook row"
	};
	const who: RawQuestion = {
		id: "bench_who",
		code: "bench_who",
		exportColumn: "bench_who",
		act: "Setting",
		label: "Who uses the bench",
		kind: "text",
		maxLength: 200,
		dependsOn: { kind: "equals", question: "bench_use", option: "yes" },
		source: "Added in Activity Mapper — no workbook row"
	};
	const copy: RawQuestion | null = play
		? {
				id: "Play_Type_1",
				code: "PlayType1",
				exportColumn: "Play_Type_1",
				act: "Play",
				label: play.settings.label,
				kind: "one",
				options: play.settings.options ?? [],
				source: play.settings.source,
				librarySource: {
					variableId: play.id,
					level: "universal",
					code: "PlayType1",
					copiedRevision: 1,
					copiedAt: "2026-12-12T15:00:00Z",
					edited: false
				}
			}
		: null;
	const running: RawQuestion = {
		id: "running_detail",
		code: "running_detail",
		exportColumn: "running_detail",
		act: "Play",
		label: "Running detail",
		kind: "text",
		maxLength: 200,
		dependsOn: { kind: "equals", question: "Play_Type_1", option: "physical" },
		source: "Added in Activity Mapper — no workbook row"
	};
	return {
		columnNaming: "questionId",
		version: "specimen-v1",
		title: "Save to library specimen",
		summary: "A made-up draft for the dev specimen.",
		source: "Dev specimen",
		status: "draft",
		inclusion: "Made up for the specimen.",
		questions: [kind, who, ...(copy ? [copy, running] : [])]
	};
}

/**
 * The variable editor and Save to library on made-up rows, laid out as the variable page and the form editor will
 * lay them out once the library can save. Every Save gets the answer the address names.
 */
export function VariableEditorSpecimen({ answer }: { answer: SpecimenAnswer }) {
	return (
		<ToastProvider>
			<Specimen answer={answer} />
		</ToastProvider>
	);
}

function Specimen({ answer }: { answer: SpecimenAnswer }) {
	const byId = useMemo(() => new Map(VARIABLES.map(variable => [variable.id, variable])), []);
	const choices = levelChoices("project", { projectManager: true, orgManager: true }, SPECIMEN_LIBRARY.sites);
	const editing = BY_CODE.get("Gate1");
	const [raw] = useState(specimenForm);
	const [saving, setSaving] = useState<RawQuestion | null>(null);
	const [tags, setTags] = useState<ReadonlyMap<string, LibrarySource>>(new Map());
	const [load, setLoad] = useState<LibraryOnScreen>({ status: "done", library: SPECIMEN_LIBRARY });
	const [lost, setLost] = useState<readonly LostSave[]>([]);
	const openers = useRef(new Map<string, HTMLButtonElement | null>());

	async function create(items: CreateItem[]): Promise<CreateOutcome> {
		await wait();
		if (answer === "lost") throw new TypeError("Failed to fetch");
		if (answer === "unconfirmed") return { status: "unconfirmed" };
		if (answer === "code-taken" || answer === "conflict")
			return {
				status: "refused",
				refusal: saveRefusal(
					{
						code: "library_code_conflict",
						taken: { code: String(items.at(-1)?.code), level: "project", existing_variable_id: NEW_ID }
					},
					byId
				)
			};
		const made = new Map<string, LibraryVariable>();
		for (const item of items) {
			const key = String(item.client_key);
			made.set(key, {
				id: key === "parent" ? NEW_PARENT_ID : NEW_ID,
				level: item.level as LibraryVariable["level"],
				organization_id: SPECIMEN_LIBRARY.context.organization_id,
				project_id: SPECIMEN_LIBRARY.context.project_id ?? null,
				site_id: (item.site_id as string | undefined) ?? null,
				code: String(item.code),
				group: String(item.group),
				section: item.section as LibraryVariable["section"],
				revision: 1,
				settings: item.settings as LibraryVariable["settings"]
			});
		}
		return { status: "created", variables: made };
	}

	/** The library "read again" after an unanswered save, which it turns out to hold. */
	async function find(save: LostSave) {
		setLost(current => withLostSave(current, save));
		setLoad(current => ({ ...current, refreshing: true }));
		await wait();
		const [like] = SPECIMEN_LIBRARY.variables;
		const made = save.variables.map((each, index) => ({
			...like!,
			variable: {
				...like!.variable,
				id: index === 0 ? NEW_ID : NEW_PARENT_ID,
				level: save.target.level,
				code: each.code,
				site_id: save.target.siteId,
				organization_id: SPECIMEN_LIBRARY.context.organization_id,
				project_id: SPECIMEN_LIBRARY.context.project_id ?? null,
				settings: { ...like!.variable.settings, label: each.sent.label }
			}
		}));
		setLoad({
			status: "done",
			library: { ...SPECIMEN_LIBRARY, variables: [...SPECIMEN_LIBRARY.variables, ...made] }
		});
	}

	return (
		<div className="flex flex-col gap-10">
			<section aria-labelledby="specimen-new" className="flex flex-col gap-4">
				<h2 id="specimen-new" className="type-mono-label text-ink-2">
					New variable · Project
				</h2>
				<VariableEditor
					mode="new"
					initial={blankDraft({ level: "project", siteId: null })}
					levelText="Project"
					variables={VARIABLES}
					timeZone="America/New_York"
					save={async draft => {
						await wait();
						return editorAnswer(answer, draft, byId);
					}}
					onReload={() => window.location.reload()}
				/>
			</section>

			{editing && (
				<section aria-labelledby="specimen-edit" className="flex flex-col gap-4">
					<h2 id="specimen-edit" className="type-mono-label text-ink-2">
						A saved variable · {editing.code}
					</h2>
					<VariableEditor
						mode="edit"
						initial={draftOf(editing)}
						levelText="Project"
						variables={VARIABLES}
						templates={[
							{
								id: "7e750000-0000-4000-8000-000000000600",
								name: "Standard Short Form",
								level: "organization",
								organization_id: SPECIMEN_LIBRARY.context.organization_id
							}
						]}
						timeZone="America/New_York"
						save={async draft => {
							await wait();
							return editorAnswer(answer, draft, byId);
						}}
						onReload={() => window.location.reload()}
					/>
				</section>
			)}

			<Island title="Save to library" meta="A made-up draft">
				<ul aria-label="Questions in this draft" className="flex flex-col divide-y divide-rule">
					{raw.questions.map(question => {
						const tag = tags.get(question.id) ?? question.librarySource;
						return (
							<li key={question.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
								<span className="flex flex-col">
									<span className="type-body text-ink">{question.label}</span>
									<span className="type-small text-ink-2">
										{tag ? (
											<>
												From the {tag.level.charAt(0).toUpperCase() + tag.level.slice(1)}{" "}
												library · <Mono>{tag.code}</Mono>
												{tags.has(question.id) ? " · saved here, unsaved in the draft" : ""}
											</>
										) : (
											"Not in a library"
										)}
									</span>
								</span>
								{!tag && (
									<Button
										ref={element => {
											openers.current.set(question.id, element);
										}}
										variant="outline"
										size="sm"
										icon="book-open"
										aria-label={`Save “${question.label}” to library`}
										onClick={() => setSaving(question)}>
										Save to library
									</Button>
								)}
							</li>
						);
					})}
				</ul>
			</Island>
			{saving && (
				<SaveToLibraryDialog
					key={saving.id}
					question={saving}
					raw={raw}
					load={load}
					choices={choices}
					create={create}
					onLinked={linked =>
						setTags(
							current =>
								new Map([
									...current,
									...linked.map(
										each =>
											[
												each.questionId,
												savedTag(each.variable, new Date().toISOString())
											] as const
									)
								])
						)
					}
					lost={lostSaveOf(lost, saving.id)}
					onLost={save => void find(save)}
					onCheck={() => undefined}
					open
					onOpenChange={open => {
						if (open) return;
						const opener = openers.current.get(saving.id);
						setSaving(null);
						window.requestAnimationFrame(() => opener?.focus());
					}}
				/>
			)}
		</div>
	);
}
