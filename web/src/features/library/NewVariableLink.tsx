"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { ButtonLink } from "@/components/contour/Button";

/**
 * The Library page's one primary action, "New variable" (LIBRARY-UI.md 4.2). On a project's page it carries
 * the level the person is looking at, so the new variable's level is already chosen (4.3: "preselected from
 * the filter the manager came from"). The filter is written with `history.replaceState`, which Next's search
 * params follow, so the link is current without a navigation.
 */

export type NewVariableLinkProps = {
	/** The new-variable page: `…/library/variables/new`. */
	href: string;
	/** A project's page carries its level filter; the organization's page adds Organization variables only. */
	carryLevel: boolean;
	/** The person may add Organization variables, so an Organization filter is carried too. */
	allowOrganization: boolean;
};

/** The level a filter names that the new-variable page can preselect, or null for none (All, Universal). */
export function carriedLevel(level: string | null, allowOrganization: boolean): string | null {
	if (level === "project" || (level?.startsWith("site-") && level.length > "site-".length)) return level;
	if (level === "organization" && allowOrganization) return level;
	return null;
}

function newVariableHref(href: string, level: string | null): string {
	return level ? `${href}?level=${encodeURIComponent(level)}` : href;
}

function PlainLink({ href }: { href: string }) {
	return (
		<ButtonLink variant="primary" icon="plus" href={href}>
			New variable
		</ButtonLink>
	);
}

function CarryingLink({ href, allowOrganization }: Omit<NewVariableLinkProps, "carryLevel">) {
	const level = useSearchParams().get("level");
	return <PlainLink href={newVariableHref(href, carriedLevel(level, allowOrganization))} />;
}

export function NewVariableLink({ href, carryLevel, allowOrganization }: NewVariableLinkProps) {
	if (!carryLevel) return <PlainLink href={href} />;
	// Until the address is read the link goes to the plain page, where the level is asked first anyway.
	return (
		<Suspense fallback={<PlainLink href={href} />}>
			<CarryingLink href={href} allowOrganization={allowOrganization} />
		</Suspense>
	);
}
