"use client";

import { InkTabs } from "@/components/contour/InkTabs";

import { templatesHref } from "./template";
import { libraryHref, type LibraryPlace } from "./variable";

/** The Library page's two views (LIBRARY-UI.md 4.2): Variables and Form templates, as ink tabs. */
export function LibraryTabs({ place }: { place: LibraryPlace }) {
	return (
		<InkTabs
			label="Library"
			items={[
				{ href: libraryHref(place), label: "Variables" },
				{ href: templatesHref(place), label: "Form templates" }
			]}
		/>
	);
}
