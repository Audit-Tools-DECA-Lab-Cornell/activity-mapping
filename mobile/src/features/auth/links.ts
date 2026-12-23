import * as Linking from "expo-linking";
import { WEB_ADDRESSES } from "@/platform/web-addresses";
import { announce } from "@/ui";

/** The privacy information, on the deployed web workspace (Org 16). One page for both apps. */
export const PRIVACY_URL = `https://${WEB_ADDRESSES.privacy}`;

/** Opens the privacy information in the browser. Says where it lives if the browser cannot open. */
export function openPrivacy(): void {
	Linking.openURL(PRIVACY_URL).catch(() => {
		announce(`The privacy information could not open here. It is at ${WEB_ADDRESSES.privacy}.`);
	});
}
