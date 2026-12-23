import "server-only";

import { Suspense } from "react";

import { TextLink } from "@/components/contour/TextLink";
import { settle } from "@/lib/workspace/result";

import { projectHref } from "../shell/navigation";
import { readProjectLibrary } from "./read";

/**
 * "Site variables (n)" on a site's page (LIBRARY-UI.md section 3, WEB-67): the project library filtered to this
 * site. The count comes from the project's one library read, never stored. A read that fails leaves the count
 * out rather than show none, and the link still opens the library, which says why it could not load. Render it
 * only for someone who may read the project library.
 */
export function SiteVariablesLink(props: { org: string; project: string; projectId: string; siteId: string }) {
	const href = projectHref(props.org, props.project, `library?level=${encodeURIComponent(`site-${props.siteId}`)}`);
	return (
		<Suspense fallback={<SiteVariables href={href} count={null} />}>
			<Counted href={href} projectId={props.projectId} siteId={props.siteId} />
		</Suspense>
	);
}

async function Counted({ href, projectId, siteId }: { href: string; projectId: string; siteId: string }) {
	const read = await settle(readProjectLibrary(projectId));
	const count = read.ok
		? read.data.variables.filter(entry => entry.variable.level === "site" && entry.variable.site_id === siteId)
				.length
		: null;
	return <SiteVariables href={href} count={count} />;
}

function SiteVariables({ href, count }: { href: string; count: number | null }) {
	return (
		<TextLink href={href} tone="ink" icon="book-open">
			Site variables{count === null ? "" : ` (${count})`}
		</TextLink>
	);
}
