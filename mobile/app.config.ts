import { readFileSync } from "node:fs";
import type { ExpoConfig } from "expo/config";
import { publicConfigSchema } from "./src/platform/config-schema.ts";

const environment = process.env["APP_ENV"] ?? "development";
if (!["development", "staging", "production"].includes(environment)) throw new RangeError("Unknown APP_ENV");

const connection = publicConfigSchema.parse(
	JSON.parse(readFileSync(`${__dirname}/config/${environment}.json`, "utf8")),
);

/** Use one native identifier across both platforms; Android package segments cannot contain hyphens. */
const applicationId = `com.decalab.activitymapper`;

const base = {
	name: "Activity Mapper",
	slug: "activity-mapper",
	version: "1.0.0",
	scheme: "activitymapper",
	orientation: "default",
	userInterfaceStyle: "automatic",
	icon: "./assets/icon.png",
	ios: {
		supportsTablet: true,
		bundleIdentifier: applicationId,
		requireFullScreen: true,
		appleTeamId: "86QG5CGM7V",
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
		// SDK 57 needs the UIKit scene lifecycle to launch apps built with Xcode 27 on iOS 27.
		["expo-build-properties", { ios: { enableSceneSupport: true } }],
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
				// The native library links Core Motion; the collector only requests foreground location.
				motionUsagePermission:
					"The location tool that shows your position on the site map includes motion detection. You can leave motion access off. Activity Mapper does not record your motion activity.",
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
	owner: "decalab-cornell",
	extra: {
		router: {},
		eas: {
			projectId: "41607db6-dc6a-4d53-b0c3-69551634cdbd",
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
