import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/contour/PageHeader";

import { specimenAnswer } from "./answers";
import { VariableEditorSpecimen } from "./VariableEditorSpecimen";

export const metadata: Metadata = {
	title: "Variable editor specimen",
	robots: { index: false, follow: false }
};

/** Like the Contour gallery: development, and preview builds made with NEXT_PUBLIC_PREVIEW_TOOLS=1. */
const PREVIEW_TOOLS = process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_PREVIEW_TOOLS === "1";

/**
 * `?answer=` picks the made-up answer every Save on the page gets: saved (the default), stale, conflict,
 * code-taken, lost or unconfirmed. Nothing here reads or saves anything.
 */
export default async function VariableEditorSpecimenPage({
	searchParams
}: {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	if (!PREVIEW_TOOLS) notFound();
	const { answer } = await searchParams;
	const chosen = specimenAnswer(Array.isArray(answer) ? answer[0] : answer);
	return (
		<main id="main" className="mx-auto flex w-full max-w-page flex-col gap-8 bg-ground px-4 py-10 sm:px-gutter">
			<PageHeader
				breadcrumbs={[{ label: "Dev tools" }, { label: "Variable editor" }]}
				title="Variable editor"
				lead="New variable, a variable's settings and Save to library on made-up library rows, before they are wired to the library's saves. Nothing here reads or saves anything; every answer is made up."
			/>
			<VariableEditorSpecimen answer={chosen} />
		</main>
	);
}
