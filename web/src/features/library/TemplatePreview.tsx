"use client";

import { useMemo } from "react";

import { ScreenState } from "@/components/contour/ScreenState";

import { CollectorPreview } from "../forms/CollectorPreview";
import { isZoneForm, toForm } from "../forms/model";
import type { RawDefinition } from "../forms/raw";

/**
 * A template as observers would see a form started from it now (6.2, C5): the collector view of its variables,
 * copied in its order from the library read the page holds. Answers here are never saved. Nothing to show for a
 * template with no variables yet.
 */
export function TemplatePreview({
	raw,
	title,
	placeName,
	headingId,
	note
}: {
	/** The copies, in the template's order (`templateCopies`). */
	raw: RawDefinition;
	title: string;
	/** The project or organization, for the collector view's header. */
	placeName: string;
	headingId: string;
	/** A line under the view: when the library was read, or why it could not be read again. */
	note?: string;
}) {
	const form = useMemo(() => toForm(raw), [raw]);
	// The collector view keeps its own place and answers: a changed list starts it again from the first question.
	const key = raw.questions.map(question => question.id).join("\n");
	return (
		<section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
			<h2 id={headingId} className="type-mono-label text-ink-2">
				As observers see it · phone
			</h2>
			{raw.questions.length === 0 ? (
				<ScreenState
					kind="empty"
					icon="smartphone"
					headingLevel={3}
					title="Nothing to show yet"
					body="Add variables from the library to see the template as observers would."
				/>
			) : (
				<CollectorPreview
					key={key}
					form={form}
					versionLabel={`${title || "Form template"} · template`}
					device="phone"
					plan={null}
					zoneId={null}
					siteName={placeName}
					zoneName={null}
					round={isZoneForm(raw) ? "Inventory round" : "Standard round"}
					mapVersion={null}
				/>
			)}
			<p className="type-small text-ink-2">
				{note ?? "Shows the variables as the library holds them now. Answers here are never saved."}
			</p>
		</section>
	);
}
