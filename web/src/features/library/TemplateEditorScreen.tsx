"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import type { Library } from "./schema";
import type { TemplateDetail } from "./template";
import { TemplateEditor } from "./TemplateEditor";

/**
 * An Organization template's page for its owners and admins: the editor, started again from the latest version
 * when the person chooses Reload after a stale save (their edits are then replaced, at their choice). The page can
 * already hold a newer version than the editor: one read after its own save, which another owner's later save
 * reached first. Reload then starts the editor from it at once, as reading again would bring nothing new.
 */
export function TemplateEditorScreen({
	org,
	placeName,
	library,
	template
}: {
	org: string;
	placeName: string;
	library: Library;
	template: TemplateDetail;
}) {
	const router = useRouter();
	const [editorKey, setEditorKey] = useState(0);
	const reloadWanted = useRef(false);
	useEffect(() => {
		if (!reloadWanted.current) return;
		reloadWanted.current = false;
		setEditorKey(key => key + 1);
	}, [template.etag]);
	return (
		<TemplateEditor
			key={editorKey}
			org={org}
			placeName={placeName}
			library={library}
			template={template}
			onReload={held => {
				if (held !== null && template.revision > held.revision) setEditorKey(key => key + 1);
				else reloadWanted.current = true;
				router.refresh();
			}}
		/>
	);
}

/** A new Organization template: nothing stored yet, so Reload only reads the page again. */
export function NewTemplateScreen({ org, placeName, library }: { org: string; placeName: string; library: Library }) {
	const router = useRouter();
	return (
		<TemplateEditor
			org={org}
			placeName={placeName}
			library={library}
			template={null}
			onReload={() => router.refresh()}
		/>
	);
}
