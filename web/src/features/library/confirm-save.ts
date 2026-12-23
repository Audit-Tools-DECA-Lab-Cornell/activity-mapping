import { type Cause, causeOf } from "@/lib/action-rejection";
import { PRODUCT_NAME } from "@/lib/brand";

import { checkReplaceAction, replaceVariableAction, type ReplaceVariableResult } from "./actions";
import type { VariableSaveOutcome } from "./VariableEditor";

/**
 * A save whose answer never reached the browser. It is never sent again on its own: the library is read for what
 * became of it, and read again each time the person presses Check again. Used by the variable's page and by New
 * variable, so both say the same thing about the same case.
 */

type Unconfirmed = Extract<VariableSaveOutcome, { status: "unconfirmed" }>;

/** What to say when the read that would settle a lost save did not come back either, and whether to offer it again. */
export function unconfirmed(cause: Cause, check: () => Promise<VariableSaveOutcome>): Unconfirmed {
	const lost = `${PRODUCT_NAME} could not confirm the save. Your wording is still here.`;
	switch (cause) {
		case "updated":
			// A page older than Activity Mapper cannot ask from here.
			return {
				status: "unconfirmed",
				message: `${lost} ${PRODUCT_NAME} was updated while this page was open. Copy your wording, then reload the page to see what was saved.`
			};
		case "signed-out":
			return {
				status: "unconfirmed",
				message: `${lost} You were signed out. Open ${PRODUCT_NAME} in another tab, sign in, then check again here.`,
				check
			};
		case "unknown":
			return { status: "unconfirmed", message: `${lost} Check again before you save again.`, check };
	}
}

type ReplaceRequest = Parameters<typeof replaceVariableAction>[0];
type Settled = Exclude<ReplaceVariableResult, { status: "unconfirmed" }>;

/** Saves a variable the library already has, once, and says what became of it in the editor's terms (`outcome`). */
export async function replaceOnce(
	request: ReplaceRequest,
	outcome: (result: Settled) => VariableSaveOutcome
): Promise<VariableSaveOutcome> {
	function settle(result: ReplaceVariableResult): VariableSaveOutcome {
		if (result.status !== "unconfirmed") return outcome(result);
		return result.again ? unconfirmed("unknown", check) : { status: "unconfirmed", message: result.message };
	}

	async function check(): Promise<VariableSaveOutcome> {
		try {
			return settle(await checkReplaceAction(request));
		} catch (error) {
			return unconfirmed(causeOf(error), check);
		}
	}

	let result: ReplaceVariableResult;
	try {
		result = await replaceVariableAction(request);
	} catch (error) {
		// Known not to have run: the editor says so, and why.
		if (causeOf(error) !== "unknown") throw error;
		return check();
	}
	return settle(result);
}
