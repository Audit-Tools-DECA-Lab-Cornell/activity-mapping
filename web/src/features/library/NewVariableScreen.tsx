"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { RadioRows } from "@/components/contour/RadioRows";
import { causeOf } from "@/lib/action-rejection";
import { PRODUCT_NAME } from "@/lib/brand";

import { createVariablesAction, readScopeLibraryAction } from "./actions";
import {
	blankDraft,
	createItem,
	type LevelChoice,
	preselected,
	replaceBody,
	saveRefusal,
	type VariableDraft
} from "./authoring";
import { replaceOnce, unconfirmed } from "./confirm-save";
import { adoptionCandidates } from "./save-to-library";
import type { LibraryVariable, VariableDetail } from "./schema";
import { retryHelps } from "./source";
import { type LibraryPlace, variablePageHref } from "./variable";
import { VariableEditor, type VariableSaveOutcome } from "./VariableEditor";

const CLIENT_KEY = "variable";

/**
 * New variable: the level first, then the variable's settings in the same editor its page uses. Saving creates it
 * and opens its page. A create whose answer never came back, from the library or to the browser, is not sent
 * again: the library is read, again if need be, and when it now holds a variable with this code here, the manager is
 * sent to inspect it rather than told it was saved. If the person typed more while the create ran, the page stays
 * with those changes, and saving them changes the variable just made at the version the create answered.
 */
export function NewVariableScreen({
	place,
	choices,
	filter,
	variables,
	timeZone
}: {
	place: LibraryPlace;
	choices: readonly LevelChoice[];
	filter: string | null;
	variables: readonly LibraryVariable[];
	timeZone: string;
}) {
	const id = useId();
	const router = useRouter();
	const [choice, setChoice] = useState<LevelChoice | null>(() => preselected(choices, filter));
	const [chosen, setChosen] = useState<LevelChoice | null>(null);
	const byId = useMemo(() => new Map(variables.map(variable => [variable.id, variable])), [variables]);
	// The variable this page made, at the version it last saved, once the create has answered.
	const [made, setMade] = useState<VariableDetail | null>(null);
	const address = { org: place.org, ...(place.scope === "project" ? { project: place.project } : {}) };

	if (!choice) return null;

	if (!chosen)
		return (
			<Island title="Level" divided={false}>
				<div className="flex flex-col gap-5">
					<RadioRows
						label="Which library the variable belongs to"
						value={choice.filter}
						onValueChange={value =>
							setChoice(choices.find(candidate => candidate.filter === value) ?? choice)
						}
						options={choices.map(candidate => ({
							value: candidate.filter,
							label: candidate.label,
							description:
								candidate.level === "organization"
									? "Every project in this organization can use it."
									: candidate.level === "project"
										? "Every form in this project can use it."
										: "Forms in this project can use it for this site."
						}))}
					/>
					<p id={`${id}-fixed`} className="type-small text-ink-2">
						The level cannot change after the variable is saved.
					</p>
					<div>
						<Button
							variant="primary"
							iconRight="arrow-right"
							aria-describedby={`${id}-fixed`}
							onClick={() => setChosen(choice)}>
							Continue
						</Button>
					</div>
				</div>
			</Island>
		);

	/** Changes the variable this page already made, at the version its last save answered. */
	function change(variable: VariableDetail, draft: VariableDraft): Promise<VariableSaveOutcome> {
		const request = {
			...address,
			variable: variable.id,
			level: variable.level,
			etag: variable.etag,
			body: replaceBody(draft)
		};
		return replaceOnce(request, result => {
			switch (result.status) {
				case "saved":
					setMade(result.variable);
					return { status: "saved", variable: result.variable };
				case "refused":
					return { status: "refused", refusal: saveRefusal(result.refusal, byId) };
				case "stale":
					// Reading this page again would start another new variable, so the way to the latest is its own page.
					return {
						...result,
						inspect: { href: variablePageHref(place, variable.id), label: `Open ${variable.code}` }
					};
				case "gone":
				case "failed":
					return { status: "failed", message: result.message };
			}
		});
	}

	/** What became of a create whose answer was lost: the library is read, and the create is not sent again. */
	async function inspect(draft: VariableDraft): Promise<VariableSaveOutcome> {
		const again = () => inspect(draft);
		let read: Awaited<ReturnType<typeof readScopeLibraryAction>>;
		try {
			read = await readScopeLibraryAction(address);
		} catch (error) {
			return unconfirmed(causeOf(error), again);
		}
		if (read.status === "failed")
			return retryHelps(read.failure)
				? unconfirmed("unknown", again)
				: {
						status: "unconfirmed",
						message: `${PRODUCT_NAME} could not confirm the save. Your wording is still here. ${read.failure.message}`
					};
		const [found] = adoptionCandidates(
			read.library.variables.map(entry => entry.variable),
			draft,
			[draft.code]
		);
		if (found)
			return {
				status: "unconfirmed",
				message: `${PRODUCT_NAME} did not confirm the save. This library now has a variable with the code ${found.code}. Open it to check it is the one you saved before you save again.`,
				inspect: { href: variablePageHref(place, found.id), label: `Open ${found.code}` }
			};
		return {
			status: "unconfirmed",
			message: `${PRODUCT_NAME} did not confirm the save, and this library has no variable with the code ${draft.code.trim()}. Save again.`,
			check: again
		};
	}

	async function save(draft: VariableDraft): Promise<VariableSaveOutcome> {
		if (made) return change(made, draft);
		let result: Awaited<ReturnType<typeof createVariablesAction>>;
		try {
			result = await createVariablesAction({ ...address, items: [createItem(draft, CLIENT_KEY)] });
		} catch (error) {
			// Known not to have run: the editor says so. Otherwise it may have been created: read before saying more.
			if (causeOf(error) !== "unknown") throw error;
			return inspect(draft);
		}
		switch (result.status) {
			case "created": {
				const saved = result.variables.find(entry => entry.clientKey === CLIENT_KEY)?.variable;
				if (saved) {
					setMade(saved);
					return { status: "saved", variable: saved };
				}
				return {
					status: "failed",
					message: `${PRODUCT_NAME} saved the variable but did not say which it is. Open the library to find it.`
				};
			}
			case "refused":
				return { status: "refused", refusal: saveRefusal(result.refusal, byId) };
			case "failed":
				return { status: "failed", message: result.message };
			case "unconfirmed":
				return inspect(draft);
		}
	}

	return (
		<VariableEditor
			mode="new"
			initial={blankDraft(chosen)}
			levelText={chosen.label}
			variables={variables}
			timeZone={timeZone}
			save={save}
			onReload={() => router.refresh()}
			leaveTo={variable => variablePageHref(place, variable.id)}
		/>
	);
}
