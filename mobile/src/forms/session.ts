import type { Answers, AnswerValue, FormDefinition } from "./definition";
import { pruneDraftAnswers } from "./draft-answers";
import { type ResolvedQuestion, visibleQuestions } from "./engine";

/**
 * One observation in progress: which question is on screen, what has been answered, and what
 * was dropped when an answer changed. Pure, so the field screen stays a renderer and the
 * behaviour can be tested without a device.
 */

export type DropNotice = {
	readonly count: number;
	readonly questions: readonly string[];
	/** Increments on every drop so the panel can re-announce an identical notice. */
	readonly token: number;
};

export type SessionState = {
	readonly index: number;
	readonly answers: Answers;
	readonly notice: DropNotice | null;
};

export type SessionAction =
	| { readonly kind: "choose"; readonly question: string; readonly option: string }
	| { readonly kind: "toggle"; readonly question: string; readonly option: string }
	| { readonly kind: "write"; readonly question: string; readonly value: string }
	| { readonly kind: "next" }
	| { readonly kind: "back" }
	| { readonly kind: "jump"; readonly index: number }
	| { readonly kind: "dismissNotice" };

/** Where the screen should go after an action. `map` means the observation point is released. */
export type SessionDestination = "stay" | "review" | "map";

export type SessionStep = {
	readonly state: SessionState;
	readonly destination: SessionDestination;
	/** A single choice moves on by itself; multi-select and text wait for Continue. */
	readonly autoAdvance: boolean;
};

export function startSession(answers: Answers = {}): SessionState {
	return { index: 0, answers, notice: null };
}

export function questionAt(form: FormDefinition, state: SessionState): ResolvedQuestion | undefined {
	const visible = visibleQuestions(form, state.answers);
	if (visible.length === 0) return undefined;
	return visible[Math.min(state.index, visible.length - 1)];
}

function withAnswer(
	form: FormDefinition,
	state: SessionState,
	question: string,
	value: AnswerValue | undefined,
): SessionState {
	const draft: Record<string, AnswerValue> = { ...state.answers };
	if (value === undefined) delete draft[question];
	else draft[question] = value;
	const { answers, dropped } = pruneDraftAnswers(form, draft);
	const notice =
		dropped.length > 0
			? {
					count: dropped.length,
					questions: dropped.map((entry) => entry.label),
					token: (state.notice?.token ?? 0) + 1,
				}
			: null;
	const visible = visibleQuestions(form, answers);
	return { index: Math.min(state.index, Math.max(visible.length - 1, 0)), answers, notice };
}

export function reduceSession(form: FormDefinition, state: SessionState, action: SessionAction): SessionStep {
	switch (action.kind) {
		case "choose": {
			const chosen = state.answers[action.question] === action.option;
			return {
				state: withAnswer(form, state, action.question, chosen ? undefined : action.option),
				destination: "stay",
				autoAdvance: !chosen,
			};
		}
		case "toggle": {
			const current = state.answers[action.question];
			const selected = Array.isArray(current) ? current : [];
			const next = selected.includes(action.option)
				? selected.filter((code) => code !== action.option)
				: [...selected, action.option];
			return {
				state: withAnswer(form, state, action.question, next.length > 0 ? next : undefined),
				destination: "stay",
				autoAdvance: false,
			};
		}
		case "write": {
			const question = form.questions.find((entry) => entry.id === action.question);
			const value =
				action.value.trim() === ""
					? undefined
					: question?.kind === "number"
						? Number.isFinite(Number(action.value))
							? Number(action.value)
							: action.value
						: action.value;
			return {
				state: withAnswer(form, state, action.question, value),
				destination: "stay",
				autoAdvance: false,
			};
		}
		case "next": {
			const visible = visibleQuestions(form, state.answers);
			const next = Math.min(state.index, Math.max(visible.length - 1, 0)) + 1;
			if (next >= visible.length)
				return { state: { ...state, notice: null }, destination: "review", autoAdvance: false };
			return {
				state: { ...state, index: next, notice: null },
				destination: "stay",
				autoAdvance: false,
			};
		}
		case "back": {
			const visible = visibleQuestions(form, state.answers);
			const previous = Math.min(state.index, Math.max(visible.length - 1, 0)) - 1;
			if (previous < 0) return { state: { ...state, notice: null }, destination: "map", autoAdvance: false };
			return {
				state: { ...state, index: previous, notice: null },
				destination: "stay",
				autoAdvance: false,
			};
		}
		case "jump": {
			const visible = visibleQuestions(form, state.answers);
			const index = Math.min(Math.max(action.index, 0), Math.max(visible.length - 1, 0));
			return { state: { ...state, index, notice: null }, destination: "stay", autoAdvance: false };
		}
		case "dismissNotice":
			return { state: { ...state, notice: null }, destination: "stay", autoAdvance: false };
	}
}
