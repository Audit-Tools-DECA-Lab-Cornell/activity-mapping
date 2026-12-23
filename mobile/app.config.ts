import { readFileSync } from "node:fs";
import type { ExpoConfig } from "expo/config";
import { publicConfigSchema } from "./src/platform/config-schema.ts";

const environment = process.env["APP_ENV"] ?? "development";
if (!["development", "staging", "production"].includes(environment)) throw new RangeError("Unknown APP_ENV");

const connection = publicConfigSchema.parse(
	JSON.parse(readFileSync(`${__dirname}/config/${environment}.json`, "utf8")),
);

/** Use one native identifier across both platforms; Android package segments cannot contain hyphens. */
const applicationId = `com.decalab.activitymapper${connection.bundleIdSuffix}`;

const base = {
	name: "Activity Mapper",
	slug: "activity-mapper",
	version: "1.0.0",
	// Expo prefers the first scheme; keep the old one registered for existing links.
	scheme: ["activitymapper", "decamark"],
	orientation: "default",
	userInterfaceStyle: "automatic",
	icon: "./assets/icon.png",
	ios: {
		supportsTablet: true,
		bundleIdentifier: applicationId,
		requireFullScreen: true,
		infoPlist: {
			ITSAppUsesNonExemptEncryption: false,
		},
	},
	android: {
		package: applicationId,
		adaptiveIcon: {
			foregroundImage: "./assets/adaptive-icon.png",
			monochromeImage: "./assets/adaptive-icon-monochrome.png",
			// The icon's ground: Contour's Day ink. The foreground layer's path and halo are drawn in it.
			backgroundColor: "#132019",
		},
		// Location is foreground-only, for "Show my location" on the field map; never in the background.
		blockedPermissions: [
			"android.permission.ACCESS_BACKGROUND_LOCATION",
			"android.permission.FOREGROUND_SERVICE_LOCATION",
			"android.permission.READ_EXTERNAL_STORAGE",
			"android.permission.WRITE_EXTERNAL_STORAGE",
			"android.permission.SYSTEM_ALERT_WINDOW",
		],
	},
	platforms: ["ios", "android"],
	plugins: [
		"expo-router",
		"expo-sqlite",
		"@maplibre/maplibre-react-native",
		"expo-system-ui",
		"expo-secure-store",
		[
			"expo-screen-orientation",
			{
				initialOrientation: "DEFAULT",
			},
		],
		"./plugins/with-large-screen-orientation",
		[
			"expo-location",
			{
				locationWhenInUsePermission:
					"Activity Mapper shows where you are on the site map while you collect, and can move the map to you. Your location is not saved or sent unless you place a point there.",
				locationAlwaysAndWhenInUsePermission: false,
				locationAlwaysPermission: false,
				motionUsagePermission: false,
				isIosBackgroundLocationEnabled: false,
				isAndroidBackgroundLocationEnabled: false,
				isAndroidForegroundServiceEnabled: false,
			},
		],
	],
	experiments: {
		typedRoutes: true,
	},
	backgroundColor: "#F0F3EC",
	extra: {
		router: {},
		eas: {
			projectId: "3b38a05c-e875-4ba6-a5df-eee550c22d5c",
		},
	},
} satisfies ExpoConfig;

export default {
	...base,
	// Expo turns null extras into objects; omit the unset endpoint and restore null at runtime.
	extra: {
		...base.extra,
		environment,
		connection: { ...connection, powersyncUrl: connection.powersyncUrl ?? undefined },
	},
} satisfies ExpoConfig;
