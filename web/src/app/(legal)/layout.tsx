import { TextLink } from "@/components/contour/TextLink";
import { PublicHeader } from "@/components/shell/PublicHeader";
import { SkipLink } from "@/components/shell/SkipLink";

import { policy } from "./policy";

const COLUMN = "mx-auto w-full max-w-3xl px-4 md:px-gutter";

/** A plain reading frame for the public policy pages: the public header, one column of text, a footer. */
export default function LegalLayout({ children }: Readonly<{ children: React.ReactNode }>) {
	return (
		<div className="relative flex min-h-dvh flex-col bg-ground">
			<SkipLink />
			<PublicHeader brandHref="/privacy">
				<nav aria-label="Policy pages" className="flex flex-wrap gap-x-6">
					<TextLink href="/privacy" tone="ink" className="inline-flex min-h-touch items-center">
						Privacy policy
					</TextLink>
					<TextLink href="/privacy/delete-data" tone="ink" className="inline-flex min-h-touch items-center">
						Delete your data
					</TextLink>
				</nav>
			</PublicHeader>
			<main id="main" tabIndex={-1} className={`${COLUMN} flex-1 pt-8 pb-14 md:pt-14`}>
				{children}
			</main>
			<footer className={`${COLUMN} pb-10`}>
				<p className="border-t border-line pt-6 type-small text-ink-2">
					{policy.appName} is an offline field collector for research teams. These pages describe the Android
					and iOS app.
				</p>
			</footer>
		</div>
	);
}
