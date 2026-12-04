import { FactsList } from "@/components/contour/FactsList";
import { Icon } from "@/components/contour/Icon";

import { levelLabel, optionGroups, variableFacts } from "./model";
import type { LibrarySite, LibraryVariable } from "./schema";

/** The level in words; a Universal variable carries the lock, because no one can change it here. */
export function LevelText({ variable, sites }: { variable: LibraryVariable; sites: readonly LibrarySite[] }) {
	const label = levelLabel(variable, sites);
	if (variable.level !== "universal") return <span>{label}</span>;
	return (
		<span className="inline-flex items-center gap-1.5">
			<Icon name="lock" size={16} className="shrink-0" />
			{label}
			<span className="sr-only">, read-only</span>
		</span>
	);
}

/**
 * A variable's settings as facts, then its answer options with their codes. Nothing here can be changed. The
 * Library page says why a Universal variable cannot change; the form editor's picker leaves that out
 * (`universalNote={false}`), because the question a variable becomes can be edited like any other.
 */
export function VariableDetails({
	variable,
	byId,
	universalNote = true,
	labelWidth = "minmax(7rem, 11rem)"
}: {
	variable: LibraryVariable;
	byId: ReadonlyMap<string, LibraryVariable>;
	universalNote?: boolean;
	/** The facts' label column; a narrow place passes "max-content" to leave the values more room. */
	labelWidth?: string;
}) {
	const facts = variableFacts(variable, byId);
	const options = optionGroups(variable.settings);
	return (
		<div className="flex max-w-4xl flex-col gap-5">
			{universalNote && variable.level === "universal" && (
				<p className="flex items-start gap-2 type-small text-ink-2">
					<Icon name="lock" size={16} className="mt-0.5 shrink-0" />
					Universal variables are the same for every organization and cannot be changed here.
				</p>
			)}
			<FactsList
				labelWidth={labelWidth}
				// A data column or source is one long word; it breaks rather than run past a narrow column.
				className="[&_dd]:[overflow-wrap:anywhere]"
				items={facts.map(fact => ({ label: fact.label, value: fact.value, mono: fact.mono }))}
			/>
			{options.map(group => (
				<div key={group.title ?? "options"} className="flex flex-col gap-2">
					<p className="type-mono-label text-ink-2">{group.title ?? "Answer options"}</p>
					<ul className="flex flex-col gap-1">
						{group.options.map(option => (
							<li key={option.code} className="flex flex-wrap items-baseline gap-x-3">
								<span className="type-body text-ink">{option.label}</span>
								<span className="type-mono-data text-ink-2">{option.code}</span>
							</li>
						))}
					</ul>
				</div>
			))}
		</div>
	);
}
