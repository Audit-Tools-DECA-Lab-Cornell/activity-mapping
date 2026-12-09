# Activity Mapping rename and web host cutover

The web workspace is renamed from DECA Mark to **Activity Mapping** and moves to a new Vercel host. This page lists what depends on the old host, the exact production steps, and how to undo them. Nothing on this page has been applied to production yet. Each production step needs the owner's go-ahead.

## Hosts

| | Host | State on 2026-12-09 |
| --- | --- | --- |
| Old (primary) | `https://decamark.vercel.app` | 200, production alias of Vercel project `deca-mark` (team `audit-tools-web-apps-deca-lab-at-cornell`) |
| New (proposed) | `https://activitymapping.vercel.app` | 404 `DEPLOYMENT_NOT_FOUND`: not claimed by any project yet |
| Custom domain | `https://maps.decalab-cornell.tech` | 200, same production deployment. Not changed by this cutover |
| Legacy | `https://field-maps.vercel.app` | 308 to `decamark.vercel.app`, path and query kept. Shows the redirect type this cutover uses |
| Previews | `https://deca-mark-<branch>-audit-tools-web-apps-deca-lab-at-cornell.vercel.app` | Unchanged as long as the Vercel project keeps the name `deca-mark` |

Keep the Vercel **project** named `deca-mark`. Renaming it changes every preview host, and the API's `browser_origin_pattern` only allows `deca-?mark-…` previews.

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
| Vercel environment variables | `NEXT_PUBLIC_SUPABASE_*`, `DECAMARK_API_URL`, `NEXT_PUBLIC_DECAMARK_API_URL`, `NEXT_PUBLIC_ANDROID_APP_URL`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | None holds the web host. No change. Names keep their `DECAMARK_` prefix on purpose |
| Collector deep links | `scheme: "decamark"` in `mobile/app.config.ts` | Custom scheme, not tied to a host. No change |

Kept as they are on purpose: package names, the `decamark` URL scheme, cookie names (`fm-*`), cache names (`decamark-public-*`), environment variable names, API routes, database identifiers and the `fieldmaps_*` Python package. Renaming them would sign people out, orphan caches or break deployed clients.

## Before production: preview

Automatic Git deployments are paused (`web/vercel.json`), so deploy a preview by hand from `web/`:

```sh
vercel deploy
```

The preview host matches `browser_origin_pattern`, so the API already allows it. Previews use the hosted Supabase project and API, so use your own account and the Training project.

On the preview, check:

1. Sign in, sign out, sign in again. The header and tab title say Activity Mapping.
2. Open a deep link while signed out, such as `/o/<org>/p/<project>/data?site=<code>`. After sign-in you land on that exact address, query included.
3. Create an invitation on the Team tab, copy its link, open it in a private window, sign in and join. The link starts with the preview's own host.
4. Join by code at `/join`.
5. Upload or download a map package (this is the call that needs CORS).

## Production steps (each needs the go-ahead)

1. **Claim the new host.** Vercel → project `deca-mark` → Settings → Domains → Add `activitymapping.vercel.app`, connected to Production. Do not change `decamark.vercel.app` yet. Both hosts now serve the same deployment.
2. **Allow the new host in the API.** Merge this change to `master`. Render redeploys the API with the new `browser_origins`. Check: `curl -si -X OPTIONS https://field-maps.onrender.com/v1/projects/00000000-0000-4000-8000-000000000000/forms -H 'Origin: https://activitymapping.vercel.app' -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: authorization'` returns `access-control-allow-origin: https://activitymapping.vercel.app`.
3. **Deploy the renamed web to production.** From `web/`: `vercel deploy --prod`. Repeat the five preview checks on `https://activitymapping.vercel.app` and on `https://decamark.vercel.app` (still serving directly).
4. **Supabase Auth.** Authentication → URL Configuration: add `https://activitymapping.vercel.app/**` to Redirect URLs, keep the old entries, then set Site URL to `https://activitymapping.vercel.app`.
5. **Email links.** Render → API service → Environment: set `EMAIL_APP_URL=https://activitymapping.vercel.app` and, if you want the new sender name, `BREVO_SENDER_NAME`. Redeploy. Send yourself an invitation and check the link.
6. **Redirect the old host.** Vercel → Domains → `decamark.vercel.app` → Edit → Redirect to `activitymapping.vercel.app`, **308 Permanent**. Vercel keeps the path and query, as `field-maps.vercel.app` already shows. Check:

   ```sh
   curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" "https://decamark.vercel.app/o/deca-lab/p/play?site=a&b=2"
   ```

   It should print `308 https://activitymapping.vercel.app/o/deca-lab/p/play?site=a&b=2`. Then open an old `/invite#t=…` link in a browser and confirm the invitation opens.

Do not remove `decamark.vercel.app` from the project. It stays as a redirect for installed collector builds, store listings, sent emails and bookmarks. Do not remove it from the API's `browser_origins` either.

No DNS change is needed: both hosts are `*.vercel.app` subdomains that Vercel serves. `maps.decalab-cornell.tech` keeps its current DNS and keeps serving production directly. Whether it should also redirect is a separate decision.

## Rollback

Each step undoes on its own, newest first:

- Step 6: Vercel → Domains → `decamark.vercel.app` → Edit → set back to "Connect to an environment: Production" (no redirect). It serves directly again within a minute.
- Step 5: set `EMAIL_APP_URL` back to `https://decamark.vercel.app` (or delete it, which uses that default) and redeploy the API.
- Step 4: set Site URL back to `https://decamark.vercel.app`. The extra Redirect URL entry is harmless and can stay.
- Step 3: Vercel → Deployments → the previous production deployment → Promote to Production (Instant Rollback). This brings back the DECA Mark name. Hosts are unaffected.
- Step 2: the extra allowed origin is harmless. To remove it, revert the commit and let Render redeploy.
- Step 1: remove `activitymapping.vercel.app` from the project's domains only after step 6 is undone, so nobody is redirected to a host that no longer answers.

## Later, outside this cutover

- Collector: rename the app (`name` and the location permission text in `mobile/app.config.ts`, the strings in `mobile/`), point its links at the new host, then set `COLLECTOR_APP_NAME` to `PRODUCT_NAME` in `web/src/lib/brand.ts` in the same release. Until then the web calls the phone app by the name observers see on their phones.
- Privacy pages: they name the collector as listed in the stores (`web/src/app/(legal)/policy.ts` uses `COLLECTOR_APP_NAME`). Renaming them changes a published policy, so update the effective date with it.
- Emails: subjects and copy in `backend/src/fieldmaps_api/email/` and `services/invitations.py`, and the Supabase templates in `supabase/templates/`, still say DECA Mark.
- Data that keeps its wording: form questions added in the editor are stamped "Added in DECA Mark — no workbook row" and "Written in DECA Mark", and the export codebook labels `received_at` "When DECA Mark received it". These are saved with forms or read by analysis scripts, so they are left alone.
- "Behaviour mapping" is the name of a form template and round type (the observation method), not of the app, so it is unchanged. Rename it separately if the method is being renamed too.
