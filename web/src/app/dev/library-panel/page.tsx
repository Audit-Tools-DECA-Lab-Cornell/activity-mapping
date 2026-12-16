import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/contour/PageHeader";

import { LibraryPanelSpecimen, type SpecimenRead } from "./LibraryPanelSpecimen";

export const metadata: Metadata = {
	title: "Library panel specimen",
	robots: { index: false, follow: false }
};

/** Like the Contour gallery: development, and preview builds made with NEXT_PUBLIC_PREVIEW_TOOLS=1. */
const PREVIEW_TOOLS = process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_PREVIEW_TOOLS === "1";

/** `?read=failed` or `?read=loading` shows the panel's other states; anything else shows the answered read. */
export default async function LibraryPanelSpecimenPage({
	searchParams
}: {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	if (!PREVIEW_TOOLS) notFound();
	const { read } = await searchParams;
	const state: SpecimenRead = read === "failed" || read === "loading" ? read : "done";
	return (
		<main id="main" className="mx-auto flex w-full max-w-page flex-col gap-8 bg-ground px-4 py-10 sm:px-gutter">
			<PageHeader
				breadcrumbs={[{ label: "Dev tools" }, { label: "Library panel" }]}
				title="Library panel"
				lead="Add from library and the source line on made-up library rows, laid out as the form editor lays them out. Nothing here reads or saves anything."
			/>
			<LibraryPanelSpecimen read={state} />
		</main>
	);
}
