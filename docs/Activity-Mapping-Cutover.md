# Activity Mapping rename and web host cutover

The web workspace is renamed from DECA Mark to **Activity Mapping** and moves to a new Vercel host. This page lists what depends on the old host, the exact production steps, and how to undo them. Nothing on this page has been applied to production yet. Each production step needs the owner's go-ahead.

## Hosts

Checked on 2026-12-09, after the owner set up the domains in Vercel.

| | Host | State |
| --- | --- | --- |
| New (primary) | `https://activity-mapping.vercel.app` | 200, production. Still serves the build from before this rename until the web is deployed again |
| Old | `https://decamark.vercel.app` | 301 to the new host, path and query kept |
| Typo guard | `https://activitymapping.vercel.app` | 301 to the new host, path and query kept |
| Custom domain | `https://maps.decalab-cornell.tech` | 301 to the new host |
| API | `https://field-maps.onrender.com` | Unchanged. Render and Supabase projects were renamed, but their hosts and the Supabase project ref stay the same |
| Previews | `https://activity-mapping-<branch>-audit-tools-web-apps-deca-lab-at-cornell.vercel.app` | The Vercel project is now named Activity Mapping. Hosts made before the rename keep their `deca-mark-…` names. See the warning below |

The Vercel project is now named Activity Mapping. The API's `browser_origin_pattern` accepts both `deca-?mark-…` and `activity-mapping-…` previews that end in the team suffix `-audit-tools-web-apps-deca-lab-at-cornell.vercel.app`.

**Preview hosts may no longer fit.** A DNS label can be at most 63 characters. `activity-mapping-git-master-audit-tools-web-apps-deca-lab-at-cornell` is already 68, so Vercel has to shorten new preview hosts. If a shortened host still ends in the team suffix, the pattern allows it. If it does not, the API cannot safely allow it, because any Vercel account could create a host with the same shape. Map package uploads and downloads then fail on that preview, and everything else works. Check the first preview after the rename. If its host drops the team suffix, give previews a fixed domain in Vercel (Settings → Domains, assigned to the Preview environment) and add that host to `browser_origins`.

The GitHub repository is now `Audit-Tools-DECA-Lab-Cornell/activity-mapper`. GitHub redirects the old name, and Vercel and Render follow the rename.

**Open issue at the time of writing:** the API allows only `https://decamark.vercel.app`, so map package uploads and downloads fail in browsers on the new host (preflight returns 400). Merging this change fixes it once Render redeploys.

## What depends on the old host

| Dependency | Where | Effect of the cutover |
| --- | --- | --- |
| API CORS allowlist | `backend/config.render.json`, `config.hosted.json` (`browser_origins`) | The new host is added beside the old one in this change. Map package uploads and downloads fail in the browser on any host not listed. Takes effect when Render redeploys the API |
| Invitation email links and project emails | `EMAIL_APP_URL` on Render (default `https://decamark.vercel.app` in `backend/src/fieldmaps_api/email/config.py`) | Links point at the old host until `EMAIL_APP_URL` is changed. They keep working through the redirect |
| Invitation links copied in the web | `lib/workspace/invitations.ts` builds them from the browser's own origin | Follow whichever host the manager uses. No change needed |
| Supabase Auth Site URL and Redirect URLs | Supabase dashboard, Authentication → URL Configuration (Site URL `https://decamark.vercel.app` per `docs/Launch-Runbook.md`) | Sign-up and password reset use six-digit codes, so they do not depend on it. Templates that use `{{ .ConfirmationURL }}` (invite, magic link, email change) do |
| Sign-in cookies | `lib/auth/actions.ts`, `lib/supabase/server.ts` | Host-only (no `Domain`), so a session on the old host is not carried to the new one. People sign in once on the new host |
| Deep links after sign-in | `lib/auth/navigation.ts` (`next=` is a relative path) | Host-independent. Verified locally: `/o/deca-lab/p/play?site=x` → `/sign-in?next=%2Fo%2Fdeca-lab%2Fp%2Fplay%3Fsite%3Dx` |
| Invitation fragment `#t=` | `features/auth/invitation.ts` | Browsers carry the fragment across a redirect that has none of its own, so `/invite#t=…` on the old host arrives intact on the new one |
| Collector app links | `mobile/src/features/auth/links.ts`, `mobile/app/(app)/(tabs)/account/*.tsx` show `decamark.vercel.app/privacy`, `/account`, `/privacy/delete-data` | Installed builds keep these links, so the old host must keep answering, by redirect, for as long as those builds are in use. Change them in a later collector build |
| Store privacy policy URL | Play Console and App Store Connect listings | Still the old host. Update the listing after the cutover. The redirect keeps it working until then |
| Installed web app (PWA) | `lib/pwa/service-worker.js` (scoped to its origin) | An install from the old host opens the old origin and is redirected. Reinstall from the new host |
| Vercel environment variables | `NEXT_PUBLIC_SUPABASE_*`, `AM_API_URL`, `NEXT_PUBLIC_AM_API_URL`, `NEXT_PUBLIC_ANDROID_APP_URL`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | None holds the web host. The API address moved from `DECAMARK_API_URL` / `NEXT_PUBLIC_DECAMARK_API_URL` to `AM_API_URL` / `NEXT_PUBLIC_AM_API_URL`, already set in Vercel. Delete the old pair after the next production deploy |
| API configuration file | `AM_CONFIG=config.render.json` on Render (was `DECAMARK_CONFIG`) | Add `AM_CONFIG` on Render **before** deploying the code that reads it. Without it the API reads `config.local.json` and does not start. Delete `DECAMARK_CONFIG` afterwards |
| Collector deep links | `scheme: "decamark"` in `mobile/app.config.ts` | Custom scheme, not tied to a host. No change |

Kept as they are on purpose: package names, the `decamark` URL scheme, cookie names (`fm-*`), cache names (`decamark-public-*`), API routes, database identifiers and the `fieldmaps_*` Python package. Renaming them would sign people out, orphan caches or break deployed clients.

## Before production: preview

Automatic Git deployments are paused (`web/vercel.json`), so deploy a preview by hand from `web/`:

```sh
vercel deploy
```

If the preview host ends in the team suffix, the API allows it (see the warning under Hosts). Previews use the hosted Supabase project and API, so use your own account and the Training project.

On the preview, check:

1. Sign in, sign out, sign in again. The header and tab title say Activity Mapping.
2. Open a deep link while signed out, such as `/o/<org>/p/<project>/data?site=<code>`. After sign-in you land on that exact address, query included.
3. Create an invitation on the Team tab, copy its link, open it in a private window, sign in and join. The link starts with the preview's own host.
4. Join by code at `/join`.
5. Upload or download a map package (this is the call that needs CORS).

## Production steps

Done by the owner:

- `activity-mapping.vercel.app` added to the project, and the project renamed to Activity Mapping.
- `field-maps.vercel.app` retired (it now returns 404).
- `decamark.vercel.app`, `activitymapping.vercel.app` and `maps.decalab-cornell.tech` redirect to it with a 301. A 301 keeps the path and query for links and bookmarks. A form POST from a page left open on the old host may arrive as a GET, so people reload once. A 308 avoids that if Vercel offers it.

Remaining, in order, each with the go-ahead:

1. **Allow the new host in the API.** Merge this change to `master`. Render rebuilds the API image with the new `browser_origins` (the file is copied into the image). Check:

   ```sh
   curl -si -X OPTIONS https://field-maps.onrender.com/v1/projects/00000000-0000-4000-8000-000000000000/forms -H 'Origin: https://activity-mapping.vercel.app' -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: authorization'
   ```

   It should return 200 with `access-control-allow-origin: https://activity-mapping.vercel.app`.
2. **Deploy the renamed web.** From `web/`: `vercel deploy --prod` (Git deploys are paused). Then run the five preview checks on `https://activity-mapping.vercel.app`.
3. **Supabase Auth** (the owner). Authentication → URL Configuration: add `https://activity-mapping.vercel.app/**` to Redirect URLs, keep the old entries, and set Site URL to `https://activity-mapping.vercel.app`.
4. **Email links** (the owner). Render → API service → Environment: set `EMAIL_APP_URL=https://activity-mapping.vercel.app` and optionally `BREVO_SENDER_NAME`. Redeploy and send yourself an invitation. Until then, emailed links go to the old host and are redirected.

Do not remove the redirecting hosts from the project, or `https://decamark.vercel.app` from the API's `browser_origins`. Installed collector builds, store listings, sent emails and bookmarks still use them, and the origin is needed if the redirect is ever rolled back.

No DNS change is needed for the `*.vercel.app` hosts. `maps.decalab-cornell.tech` keeps its DNS record and is redirected in Vercel.

## Rollback

Each step undoes on its own, newest first:

- Redirects: Vercel → Domains → `decamark.vercel.app` (and `maps.decalab-cornell.tech`) → Edit → set back to "Connect to an environment: Production". It serves directly again within a minute, and the API still allows it.
- Step 4: set `EMAIL_APP_URL` back to `https://decamark.vercel.app` (or delete it, which uses that default) and redeploy the API.
- Step 3: set Site URL back to `https://decamark.vercel.app`. The extra Redirect URL entry is harmless and can stay.
- Step 2: Vercel → Deployments → the previous production deployment → Promote to Production (Instant Rollback). This brings back the DECA Mark name. Hosts are unaffected.
- Step 1: the extra allowed origin is harmless, and removing it breaks map packages on the new host. Revert it only together with the redirects.
- The new domain: remove `activity-mapping.vercel.app` from the project only after the redirects are undone, so nobody is redirected to a host that no longer answers.

## Later, outside this cutover

- Collector: rename the app (`name` and the location permission text in `mobile/app.config.ts`, the strings in `mobile/`), point its links at the new host, then set `COLLECTOR_APP_NAME` to `PRODUCT_NAME` in `web/src/lib/brand.ts` in the same release. Until then the web calls the phone app by the name observers see on their phones.
- Privacy pages: they name the collector as listed in the stores (`web/src/app/(legal)/policy.ts` uses `COLLECTOR_APP_NAME`). Renaming them changes a published policy, so update the effective date with it.
- Emails: subjects and copy in `backend/src/fieldmaps_api/email/` and `services/invitations.py`, and the Supabase templates in `supabase/templates/`, still say DECA Mark.
- Data that keeps its wording: form questions added in the editor are stamped "Added in DECA Mark — no workbook row" and "Written in DECA Mark", and the export codebook labels `received_at` "When DECA Mark received it". These are saved with forms or read by analysis scripts, so they are left alone.
- "Behaviour mapping" is the name of a form template and round type (the observation method), not of the app, so it is unchanged. Rename it separately if the method is being renamed too.
