/**
 * The display names used by the workspace and the installed collector. Page titles, the header wordmark,
 * the install manifest and handoff instructions read them from here.
 *
 * Deployment and persistence identifiers are separate. Existing hosts, routes, environment variables,
 * browser storage keys, cookies, cache names and database identifiers stay compatible across display renames.
 */

/** The shared product name. */
export const PRODUCT_NAME = "Activity Mapper";

/** The name used for the installed collector in handoff instructions and privacy pages. */
export const COLLECTOR_APP_NAME = PRODUCT_NAME;

/** The short line under the name, used on the home page title and in the eyebrow of the sign-in pages. */
export const PRODUCT_TAGLINE = "Offline field collection for research teams";
