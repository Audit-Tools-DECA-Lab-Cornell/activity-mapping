"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether a media query matches, following it as the window changes. False while the server renders and
 * while React hydrates, so the first render matches the server's; use it only for things that are not
 * shown until the person asks for them (a panel opened by a button), never for the page's first layout.
 */
export function useMediaQuery(query: string): boolean {
	const subscribe = useCallback(
		(notify: () => void) => {
			const list = window.matchMedia(query);
			list.addEventListener("change", notify);
			return () => list.removeEventListener("change", notify);
		},
		[query]
	);
	return useSyncExternalStore(
		subscribe,
		() => window.matchMedia(query).matches,
		() => false
	);
}
