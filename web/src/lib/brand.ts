/**
 * The names people see. Every page title, the header wordmark, the install manifest and the help text read
 * them from here, so a rename is one edit.
 *
 * Only display text lives here. Package names, cookie and cache names, environment variables, API routes and
 * database identifiers keep their historical `decamark` / `fieldmaps` names on purpose: renaming them would
 * sign people out, orphan caches or break deployed clients.
 */

/** The product, as the web workspace names itself. */
export const PRODUCT_NAME = "Activity Mapping";

/**
 * The installed phone collector, as it appears on observers' home screens and in the stores. It keeps its
 * current name until a collector build carrying the new name ships, so instructions such as "Open the …
 * app" match what observers see on their phones. Set it to `PRODUCT_NAME` in the same change that ships
 * that build. The privacy pages (`app/(legal)/policy.ts`) describe that store listing and use this name too.
 */
export const COLLECTOR_APP_NAME = "DECA Mark";

/** The short line under the name, used on the home page title and in the eyebrow of the sign-in pages. */
export const PRODUCT_TAGLINE = "Offline field collection for research teams";
