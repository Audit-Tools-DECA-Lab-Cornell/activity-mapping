# Activity Mapping rename and web host cutover

The web workspace is renamed from DECA Mark to **Activity Mapping** and moves to a new Vercel host. This page records the domain changes already reported and the remaining verification and rollout steps. Each remaining production step needs the owner's go-ahead.

## Hosts

Checked on 2026-12-09, after the owner set up the domains in Vercel.

| | Host | State |
| --- | --- | --- |
| New (primary) | `https://activity-mapping.vercel.app` | 200 at the time of the check. Confirm the deployment revision before treating it as the renamed release |
| Old | `https://decamark.vercel.app` | 301 to the new host, path and query kept |
| Typo guard | `https://activitymapping.vercel.app` | 301 to the new host, path and query kept |
| Custom domain | `https://maps.decalab-cornell.tech` | 301 to the new host |
| Legacy web | `https://field-maps.vercel.app` | 404 at the time of the check; previously redirected to `decamark.vercel.app`. Restore the redirect if links to this retired address are still needed |
| API | `https://field-maps.onrender.com` | Unchanged. Render and Supabase projects were renamed, but their hosts and the Supabase project ref stay the same |
| Previews | The actual Vercel deployment origin, or an owned domain assigned to a preview branch | List the exact origin in the isolated preview API's `browser_origins` |

The Vercel project is now named Activity Mapping. [Vercel shortens generated labels](https://vercel.com/docs/deployments/generated-urls#truncation) to fit within 63 characters. The unshortened name for even a `master` branch alias would be 68. Do not construct a preview origin from the project and team names or broaden the legacy `deca-?mark-…` pattern. The production API keeps its existing allowlist.

The [GitHub repository](https://github.com/Audit-Tools-DECA-Lab-Cornell/activity-mapping) is `Audit-Tools-DECA-Lab-Cornell/activity-mapping`. The bundled API configs list both production web hosts. The existing Render service reads a mounted runtime file instead, so that source allowlist does not establish what the deployed service allows.

## What depends on the old host

| Dependency | Where | Effect of the cutover |
| --- | --- | --- |
| API CORS allowlist | `browser_origins` in Render's selected runtime file | Both production web origins must be allowed by the running service. Editing the bundled `config.render.json` does not update a mounted file |
| Invitation email links and project emails | `EMAIL_APP_URL` on Render (default `https://decamark.vercel.app` in `backend/src/fieldmaps_api/email/config.py`) | Links point at the old host until `EMAIL_APP_URL` is changed. They keep working through the redirect |
| Invitation links copied in the web | `lib/workspace/invitations.ts` builds them from the browser's own origin | Follow whichever host the manager uses. No change needed |
| Supabase Auth Site URL and Redirect URLs | Supabase dashboard, Authentication → URL Configuration (Site URL `https://decamark.vercel.app` per `docs/Launch-Runbook.md`) | Sign-up and password reset use six-digit codes, so they do not depend on it. Templates that use `{{ .ConfirmationURL }}` (invite, magic link, email change) do |
| Sign-in cookies | `lib/auth/actions.ts`, `lib/supabase/server.ts` | Host-only (no `Domain`), so a session on the old host is not carried to the new one. People sign in once on the new host |
| Deep links after sign-in | `lib/auth/navigation.ts` (`next=` is a relative path) | Host-independent. Verified locally: `/o/deca-lab/p/play?site=x` → `/sign-in?next=%2Fo%2Fdeca-lab%2Fp%2Fplay%3Fsite%3Dx` |
| Invitation fragment `#t=` | `features/auth/invitation.ts` | Browsers carry the fragment across a redirect that has none of its own, so `/invite#t=…` on the old host arrives intact on the new one |
| Collector app links | `mobile/src/features/auth/links.ts`, `mobile/app/(app)/(tabs)/account/*.tsx` show `decamark.vercel.app/privacy`, `/account`, `/privacy/delete-data` | Installed builds keep these links, so the old host must keep answering, by redirect, for as long as those builds are in use. Change them in a later collector build |
| Store privacy policy URL | Play Console and App Store Connect listings | Still the old host. Update the listing after the cutover. The redirect keeps it working until then |
| Installed web app (PWA) | `lib/pwa/service-worker.js` (scoped to its origin) | An install from the old host opens the old origin and is redirected. Reinstall from the new host |
| Vercel API address | `DECAMARK_API_URL` and `NEXT_PUBLIC_DECAMARK_API_URL` | Keep both; they point to the existing Render API in production. `AM_API_URL` and `NEXT_PUBLIC_AM_API_URL` are fallback aliases only. The browser address is compiled into the build |
| API configuration file | `AM_CONFIG=/etc/secrets/decamark-runtime.json` on the existing Render service | Keep this path. If an older build needs `DECAMARK_CONFIG`, use the same mounted path for both keys; `DECAMARK_CONFIG` takes precedence when set. Do not switch to the bundled `config.render.json` as part of the rename |
| Collector deep links | `scheme: "decamark"` in `mobile/app.config.ts` | Custom scheme, not tied to a host. No change |

Kept as they are on purpose: package names, the `decamark` URL scheme, cookie names (`fm-*`), cache names (`decamark-public-*`), API routes, database identifiers and the `fieldmaps_*` Python package. Renaming them would sign people out, orphan caches or break deployed clients.

## Before production: preview

First run the browser checks against local Supabase and the local API, with synthetic accounts only. From the repository root:

```sh
sh scripts/e2e-local.sh --stop-web --project=desktop-1440 \
  e2e/sign-in.spec.ts e2e/sign-out.spec.ts e2e/invite-viewer.spec.ts \
  e2e/join-observer.spec.ts e2e/packages.spec.ts
```

For the hosted preview, first confirm that **Vercel Preview** uses a non-production Supabase project and API service with synthetic data. If those still point at production, stop after the loopback tests until an isolated staging stack is available. Automatic Git deployments are paused (`web/vercel.json`); the owner can deploy the preview with `vercel deploy` from `web/` once those settings are in place.

Copy the exact HTTPS origin from the Vercel deployment to the preview API's `browser_origins`. For repeatable checks, assign an owned custom domain to the preview branch and list that origin instead. After the preview API reloads, verify `/ready` and confirm that a package-upload preflight returns the exact preview origin in `Access-Control-Allow-Origin`.

On the preview, check:

1. Sign in, sign out, sign in again. The header and tab title say Activity Mapping.
2. Open a deep link while signed out, such as `/o/<org>/p/<project>/data?site=<code>`. After sign-in you land on that exact address, query included.
3. Create an invitation on the Team tab, copy its link, open it in a private window, sign in and join. The link starts with the preview's own host.
4. Join by code at `/join`.
5. Upload and download a synthetic map package from the browser. Confirm that package transfers go directly to the preview API.

## Production steps

Done by the owner:

- `activity-mapping.vercel.app` added to the project, and the project renamed to Activity Mapping.
- `field-maps.vercel.app` retired (it now returns 404).
- `decamark.vercel.app`, `activitymapping.vercel.app` and `maps.decalab-cornell.tech` redirect to it with a 301. A 301 keeps the path and query for links and bookmarks. A form POST from a page left open on the old host may arrive as a GET, so people reload once. A 308 avoids that if Vercel offers it.

Remaining, in order, each with the go-ahead:

1. **Verify the API before deploying the web.** Keep the mounted Render config selected. Check `/ready`, then check the new origin:

   ```sh
   curl -si -X OPTIONS https://field-maps.onrender.com/v1/projects/00000000-0000-4000-8000-000000000000/forms -H 'Origin: https://activity-mapping.vercel.app' -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: authorization'
   ```

   Both checks must return 200; the preflight must include `access-control-allow-origin: https://activity-mapping.vercel.app`. If readiness reports a schema mismatch, compare the deployed API revision with the hosted migration ledger before changing settings; see the [schema 3 rollout guide](../database/hosted/form-schema3-rollout.md). If the origin is missing, have the owner add `https://activity-mapping.vercel.app` beside `https://decamark.vercel.app` in `browser_origins` of the mounted runtime config. Leave its database, Auth and recovery settings intact. Recheck after the approved API deploy.
2. **Deploy the renamed web.** From `web/`: `vercel deploy --prod` (Git deploys are paused). Then run the five preview checks on `https://activity-mapping.vercel.app`.
3. **Supabase Auth** (the owner). Authentication → URL Configuration: add `https://activity-mapping.vercel.app/**` to Redirect URLs, keep the old entries, and set Site URL to `https://activity-mapping.vercel.app`.
4. **Email links** (the owner). Render → API service → Environment: set `EMAIL_APP_URL=https://activity-mapping.vercel.app` and optionally `BREVO_SENDER_NAME`. Redeploy and send yourself an invitation. Until then, emailed links go to the old host and are redirected.

Do not remove the redirecting hosts from the project, or `https://decamark.vercel.app` from the API's `browser_origins`. Installed collector builds, store listings, sent emails and bookmarks still use them, and the origin is needed if the redirect is ever rolled back.

No DNS change is needed for the `*.vercel.app` hosts. `maps.decalab-cornell.tech` keeps its DNS record and is redirected in Vercel.

## Rollback

Each step undoes on its own, newest first:

- Earlier source revisions don't read the `AM_*` aliases. To rebuild an older API revision, set `DECAMARK_CONFIG` to the same mounted config path as `AM_CONFIG` before deploying it. Keep the existing web API keys available for the same reason.
- Redirects: Vercel → Domains → `decamark.vercel.app` (and `maps.decalab-cornell.tech`) → Edit → set back to "Connect to an environment: Production". It serves directly again within a minute, and the API still allows it.
- Step 4: set `EMAIL_APP_URL` back to `https://decamark.vercel.app` (or delete it, which uses that default) and redeploy the API.
- Step 3: set Site URL back to `https://decamark.vercel.app`. The extra Redirect URL entry is harmless and can stay.
- Step 2: Vercel → Deployments → the previous production deployment → Promote to Production (Instant Rollback). This brings back the DECA Mark name. Hosts are unaffected.
- Step 1: keep both production CORS origins when rolling back the API. Removing the new one breaks map-package transfers until traffic is back on the old host.
- The new domain: remove `activity-mapping.vercel.app` from the project only after the redirects are undone, so nobody is redirected to a host that no longer answers.

## Later, outside this cutover

- Render filename cleanup: once the API is healthy, add `am-runtime.json` with the same contents as `decamark-runtime.json`. On an approved deploy, point the configured key or keys to `/etc/secrets/am-runtime.json` and confirm `/ready` and CORS. Keep the original file until the rollback window ends; to undo the change, point the keys back at it and redeploy.
- Collector: rename the app (`name` and the location permission text in `mobile/app.config.ts`, the strings in `mobile/`), point its links at the new host, then set `COLLECTOR_APP_NAME` to `PRODUCT_NAME` in `web/src/lib/brand.ts` in the same release. Until then the web calls the phone app by the name observers see on their phones.
- Privacy pages: they name the collector as listed in the stores (`web/src/app/(legal)/policy.ts` uses `COLLECTOR_APP_NAME`). Renaming them changes a published policy, so update the effective date with it.
- Emails: subjects and copy in `backend/src/fieldmaps_api/email/` and `services/invitations.py`, and the Supabase templates in `supabase/templates/`, still say DECA Mark.
- Data that keeps its wording: form questions added in the editor are stamped "Added in DECA Mark — no workbook row" and "Written in DECA Mark", and the export codebook labels `received_at` "When DECA Mark received it". These are saved with forms or read by analysis scripts, so they are left alone.
- "Behaviour mapping" is the name of a form template and round type (the observation method), not of the app, so it is unchanged. Rename it separately if the method is being renamed too.
