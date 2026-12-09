import type { MetadataRoute } from "next";

import { PRODUCT_NAME } from "@/lib/brand";
import { CONTOUR } from "@/lib/contour";

export default function manifest(): MetadataRoute.Manifest {
	return {
		name: PRODUCT_NAME,
		short_name: PRODUCT_NAME,
		description: `Manage ${PRODUCT_NAME} projects, places, instruments and collected observations.`,
		start_url: "/o",
		display: "standalone",
		// Contour's Day ground, the same value the collector opens on.
		background_color: CONTOUR.themes.day.ground,
		theme_color: CONTOUR.themes.day.ground,
		orientation: "any",
		// The Activity Maps app icon; sources and rebuild steps are in mobile/assets/icon-source/.
		icons: [
			{ src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
			{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
			{ src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
			{ src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
		]
	};
}
