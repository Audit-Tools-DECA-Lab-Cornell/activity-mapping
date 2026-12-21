"use client";

import { useId } from "react";

import { Field } from "@/components/contour/Field";
import { Select } from "@/components/contour/Select";
import { TextInput } from "@/components/contour/TextInput";
import type { Condition } from "@/lib/forms";

import { availableOptions } from "./available-options";
import type { RawQuestion } from "./raw";

type Rule = Exclude<Condition, { kind: "all" | "any" }>;

/**
 * How a rule names what it depends on. A form's rule names an earlier question by its wording and ID; a library
 * variable's rule names another variable by its code and wording, never by its identity.
 */
export type RuleNaming = {
	/** The field's label. */
	readonly target: string;
	/** A choice as the list shows it. */
	readonly describe: (question: RawQuestion) => string;
	/** The choice shown when the rule names something that is not among the choices. */
	readonly missing: (id: string) => string;
	/** Said under "Show this question" when there is nothing to choose from. */
	readonly none: string;
};

export const FORM_NAMING: RuleNaming = {
	target: "Earlier question",
	describe: question => `${question.label} (${question.id})`,
	missing: id => `${id} — choose an earlier question`,
	none: "Conditions can refer to questions earlier in this form."
};
const OPERATORS = [
	{ kind: "answered", label: "Has an answer" },
	{ kind: "equals", label: "Equals" },
	{ kind: "notEquals", label: "Does not equal" },
	{ kind: "includes", label: "Includes" }
] as const;

export function ConditionRuleEditor({
	value,
	earlier,
	readOnly,
	onChange,
	naming = FORM_NAMING
}: {
	value: Rule;
	earlier: readonly RawQuestion[];
	readOnly: boolean;
	onChange: (condition: Condition) => void;
	naming?: RuleNaming;
}) {
	const id = useId();
	const target = earlier.find(question => question.id === value.question);
	const uniqueOptions = availableOptions(target);
	const operators = OPERATORS.filter(
		operator =>
			operator.kind === "answered" ||
			(target?.kind === "many"
				? operator.kind === "includes"
				: target?.kind !== "number" && operator.kind !== "includes")
	);
	function changeOperator(kind: string) {
		if (kind === "answered") onChange({ kind, question: value.question });
		else if (kind === "equals" || kind === "notEquals" || kind === "includes")
			onChange({
				kind,
				question: value.question,
				option: "option" in value ? value.option : (uniqueOptions[0]?.code ?? "")
			});
	}
	return (
		<div className="flex min-w-0 flex-col gap-3">
			<Field label={naming.target} htmlFor={`${id}-question`}>
				{readOnly ? (
					<TextInput value={target ? naming.describe(target) : naming.missing(value.question)} readOnly />
				) : (
					<Select
						value={value.question}
						onChange={event => onChange({ kind: "answered", question: event.target.value })}>
						{!target && <option value={value.question}>{naming.missing(value.question)}</option>}
						{earlier.map(question => (
							<option key={question.id} value={question.id}>
								{naming.describe(question)}
							</option>
						))}
					</Select>
				)}
			</Field>
			<Field label="Condition" htmlFor={`${id}-operator`}>
				{readOnly ? (
					<TextInput
						readOnly
						value={OPERATORS.find(operator => operator.kind === value.kind)?.label ?? value.kind}
					/>
				) : (
					<Select value={value.kind} onChange={event => changeOperator(event.target.value)}>
						{!operators.some(operator => operator.kind === value.kind) && (
							<option value={value.kind}>
								{OPERATORS.find(operator => operator.kind === value.kind)?.label} — choose a supported
								condition
							</option>
						)}
						{operators.map(operator => (
							<option key={operator.kind} value={operator.kind}>
								{operator.label}
							</option>
						))}
					</Select>
				)}
			</Field>
			{value.kind !== "answered" && (
				<Field
					label="Answer"
					htmlFor={`${id}-option`}
					error={
						!readOnly && value.option.trim() === ""
							? "Choose or enter an answer for this condition."
							: undefined
					}>
					{readOnly ? (
						<TextInput
							readOnly
							value={uniqueOptions.find(option => option.code === value.option)?.label ?? value.option}
						/>
					) : uniqueOptions.length > 0 ? (
						<Select
							value={value.option}
							onChange={event => onChange({ ...value, option: event.target.value })}>
							{!uniqueOptions.some(option => option.code === value.option) && (
								<option value={value.option}>{value.option || "Choose an answer"}</option>
							)}
							{uniqueOptions.map(option => (
								<option key={option.code} value={option.code}>
									{option.label}
								</option>
							))}
						</Select>
					) : (
						<TextInput
							value={value.option}
							onChange={event => onChange({ ...value, option: event.target.value })}
						/>
					)}
				</Field>
			)}
		</div>
	);
}
