"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";

import { Button } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { RadioRows } from "@/components/contour/RadioRows";
import { PRODUCT_NAME } from "@/lib/brand";

import { createVariablesAction, readScopeLibraryAction } from "./actions";
import { blankDraft, createItem, type LevelChoice, preselected, saveRefusal, type VariableDraft } from "./authoring";
import { adoptionCandidates } from "./save-to-library";
import type { LibraryVariable } from "./schema";
import { type LibraryPlace, variablePageHref } from "./variable";
import { VariableEditor, type VariableSaveOutcome } from "./VariableEditor";

const CLIENT_KEY = "variable";

/**
 * New variable: the level first, then the variable's settings in the same editor its page uses. Saving creates it
 * and opens its page. A create whose answer never came back is not sent again: the library is read and, when it
 * now holds a variable with this code here, the manager is sent to inspect it rather than told it was saved.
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

	async function save(draft: VariableDraft): Promise<VariableSaveOutcome> {
		const result = await createVariablesAction({ ...address, items: [createItem(draft, CLIENT_KEY)] });
		switch (result.status) {
			case "created": {
				const made = result.variables.find(entry => entry.clientKey === CLIENT_KEY)?.variable;
				if (made) return { status: "saved", variable: made };
				return {
					status: "failed",
					message: `${PRODUCT_NAME} saved the variable but did not say which it is. Open the library to find it.`
				};
			}
			case "refused":
				return { status: "refused", refusal: saveRefusal(result.refusal, byId) };
			case "failed":
				return { status: "failed", message: result.message };
			case "unconfirmed": {
				const read = await readScopeLibraryAction(address).catch(() => null);
				const found =
					read?.status === "done"
						? adoptionCandidates(
								read.library.variables.map(entry => entry.variable),
								draft,
								[draft.code]
							)[0]
						: undefined;
				if (found)
					return {
						status: "failed",
						message: `${PRODUCT_NAME} did not confirm the save. This library now has a variable with the code ${found.code}. Open it to check it is the one you saved before you save again.`,
						inspect: { href: variablePageHref(place, found.id), label: `Open ${found.code}` }
					};
				return {
					status: "failed",
					message:
						read?.status === "done"
							? `${PRODUCT_NAME} did not confirm the save, and this library has no variable with the code ${draft.code.trim()}. Save again.`
							: `${PRODUCT_NAME} could not confirm the save. Your wording is still here. Reload the page to check before you save again.`
				};
			}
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
