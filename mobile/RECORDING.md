# Private App Review walkthrough

Run `pnpm record:mobile --help` at the repository root. This tool requests one physical iPhone from [Mobile Next](https://mobilenext.ai/docs/cloud/tools-and-prompts), starts the app after session capture begins and preserves the original video. The target is a private review walkthrough. It does not publish to App Store Connect or Drive.

## Before a run

1. Use macOS, Node 24, pnpm 10.17.1, FFmpeg and ffprobe. Use a standalone iPhone IPA built for `com.decalab.activitymapper`. Confirm the version, build number, backend and SHA-256 against the intended release. [Mobile Next re-signs the IPA](https://mobilenext.ai/docs/cloud/apps). This does not establish a TestFlight installation. If Apple requires TestFlight or a newer OS than available, use the required device and installation instead.
2. Use a dedicated demo account with completed onboarding, an observer code, Training access and no real study data. The demo login goes to the provider for input on the phone. Its email and any visible data can appear in the recording. The video is visible to Mobile Next organization members. Use a trusted organization and rotate the demo password after testing.
3. Run the two checks below. The first stays local. The second prompts for the Mobile Next API key and checks the current balance, recording capability and newest listed eligible iPhone OS. Neither uploads nor allocates a phone. Enter secrets only at hidden terminal prompts.

```sh
pnpm record:mobile --check ~/Downloads/activity-mapper.ipa
pnpm record:mobile --preflight ~/Downloads/activity-mapper.ipa
```

## Choose one live run

| Command | Where it stops |
| --- | --- |
| `pnpm record:mobile --record ~/Downloads/activity-mapper.ipa` | Launch, show registration, sign in, open Training → Practice garden, download the map, begin a Standard session, place a point and enter sample answers. Stop on review before saving. |
| `pnpm record:mobile --save-training ~/Downloads/activity-mapper.ipa` | Continue through Save, Observations and Review account deletion. **Writes one synthetic observation that can upload to Training.** Use only with permission to make that write. |
| `pnpm record:mobile --public ~/Downloads/activity-mapper.ipa` | Launch and show the registration and sign-in screens without a login. Costs the same minimum as the longer runs. |

The script never submits registration or confirms deletion. If Apple asks to see those actions completed, plan a separate walkthrough with an authorized disposable account. Check the actual review request before submitting any video.

Each live run requests a one-day expiry on new uploads. Existing identical uploads may retain their previous expiry. The final balance check requires ten included minutes and cleanup begins after 405 seconds including provisioning. The build 5 Training capture uses a portrait iPhone Air at standard display settings. The device reports a 420 × 912 point screen and 1260 × 2736 native screenshots. The recorder checks the Continue footer position before touching any answer and checks that each selection advances the question before proceeding. [Mobile Next bills at least five minutes per allocation](https://mobilenext.ai/pricing/). The provider controls spending limits. Avoid concurrent sessions. Ctrl-C requests cleanup. Keep the terminal open until release is confirmed. If interrupted during provisioning, the script waits for the device serial to release it. After a crash, loss of connectivity or an unconfirmed release, open the session in [Mobile Next](https://app.mobilenext.ai/) and release the device.

## Check and recover

Open the printed `outputs/mobile-review/run-*/` directory. It is ignored by Git. The manifest records the requested model, build hash, session ID, mode and whether the selected steps finished. A failed flow may still yield a partial video. The downloader checks dimensions, duration and full video decoding. Watch the clip for launch, legibility, exposed data and coverage before sharing it. A completed flow does not verify upload receipts or Apple acceptance.

If the recording is still processing, use the session ID printed before allocation. This retrieves the existing video into a new directory without renting another device.

```sh
pnpm record:mobile --download SESSION_UUID
```

Run `pnpm record:mobile:test` for offline regression tests. They use simulated provider responses and a locally generated video.

## Appetize screenshots

Use a Release iOS Simulator `.app` built with `APP_ENV=production`. The simulator executable needs an `application-identifier` in its `__TEXT,__entitlements` section so SecureStore can read and write its keychain item. An unsigned build without this section can reach the sign-in screen and receive a successful Auth response, then fail when saving the session.

For a simulator build with signing disabled, pass the simulator entitlements plist to the app target's linker using `-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker <plist>`. Set `application-identifier` and the single `keychain-access-groups` entry to a simulator-only prefix followed by the app bundle ID. Check the executable using `otool -l`, then use a private Appetize build to verify sign-in and capture native PNGs. The App Store build uses its own distribution entitlements.
