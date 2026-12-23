"use client";

import { type RefObject, useEffect, useRef } from "react";

/**
 * Whether this page is still open, for an answer that arrives after the person may have gone elsewhere: a call sent
 * from a page is answered even when the page is gone, and must not take the person back, or speak of what the page
 * no longer shows.
 */
export function useHere(): RefObject<boolean> {
	const here = useRef(true);
	useEffect(() => {
		here.current = true;
		return () => {
			here.current = false;
		};
	}, []);
	return here;
}
