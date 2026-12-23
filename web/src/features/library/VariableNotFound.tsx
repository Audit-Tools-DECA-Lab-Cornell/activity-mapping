import type { Crumb } from "@/components/contour/Breadcrumbs";
import { ButtonLink } from "@/components/contour/Button";
import { Island } from "@/components/contour/Island";
import { PageHeader } from "@/components/contour/PageHeader";
import { ScreenState } from "@/components/contour/ScreenState";

/**
 * A variable page whose variable this library does not have (WEB-63): deleted since the link was made, or
 * another project's. Said once, with the way back to the Library page; nothing that looks like a variable.
 */
export function VariableNotFound({ libraryHref, breadcrumbs }: { libraryHref: string; breadcrumbs: Crumb[] }) {
	return (
		<div className="flex flex-col gap-6">
			<PageHeader title="Variable" breadcrumbs={breadcrumbs} />
			<Island flush divided={false}>
				<ScreenState
					kind="empty"
					icon="book-open"
					headingLevel={2}
					title="This variable is not in the library"
					body="It may have been deleted, or it belongs to another project."
					actions={
						<ButtonLink variant="ink" icon="arrow-left" href={libraryHref}>
							Back to Library
						</ButtonLink>
					}
				/>
			</Island>
		</div>
	);
}
