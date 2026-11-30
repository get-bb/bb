# @bb/mobile

Native iOS/Android client for bb (Expo SDK 58, React Native 0.88, Expo
Router, NativeWind v5).

Status: a native shell around the web interface (#2515). `app/webview.tsx`
loads the active server's web app in `react-native-webview` and talks to it
over `@bb/mobile-bridge` (handshake, haptics, app-icon badge, share, open
external links, open native screens, save files on iOS). The shell locks
page zoom so a pinch or double-tap cannot scale the UI. Threads, projects, plugins and server
settings run in the page. The native screens cover what the page cannot
own: first-run pairing (Direct URL and bb connect QR / code enrollment),
saved servers, This device settings (appearance, haptics, notifications,
reload the page, clear website data), push registration and notification
taps, deep links, quick actions, share intents and the connection banner.
External links use the web app's `shellOpenExternal` helper and the native
bridge to open through the OS URL handler. Application links use the version-3
`open-application` request: the shared web UI handles confirmation and saved
approvals in site-local localStorage; the native client validates the destination,
launches it, and reports opening errors back to the page. Older web pages keep the existing bridge
capabilities; no new capability enum value is advertised. The `Mobile E2E` GitHub workflow
drives the shell flows.

## Prerequisites (macOS)

For Android development, install Android Studio's SDK, a current Android SDK
platform and build tools, and Java 17. Set `ANDROID_HOME` to the SDK directory
(`$HOME/Library/Android/sdk` on macOS) and add its `platform-tools` and `emulator`
directories to PATH. Start an emulator or attach an Android phone with USB
debugging enabled.

### Android local APK and verification

For development threads, build the standalone **bb dev** app from the repo root:

```bash
pnpm mobile:apk:dev
adb install -r apps/mobile/build-output/bb-dev.apk
```

The APK is `apps/mobile/build-output/bb-dev.apk`. It has an orange bb launcher
icon, favicon, and splash logo, the name **bb dev**, and package `app.getbb.mobile.dev`, so it
installs alongside the regular app with separate saved servers and data. It
embeds the Release JS bundle and runs without Metro, EAS, Firebase, or production
signing credentials. Pair it with the development server through Add server or
a pairing code. It does not claim production HTTPS app links or use the
production Firebase configuration; Android themed icons use the system tint.
Dev launcher assets tint the existing shaded mobile artwork using the orange
palette and tinting method from `apps/app/scripts/generate-pwa-icons.mjs`,
preserving the original dimensions, alpha, and launcher padding. The transparent
splash asset stores the original light logo's shading in orange RGB and uses
the dark logo's silhouette alpha. This keeps transparency at the edges rather
than throughout the shaded mark, avoiding darkening during native image
generation. Both light and dark splash screens use the orange logo.

Use `pnpm mobile:apk:dev -- x86_64` for an Intel emulator. The default is
`arm64-v8a` for a physical phone. Install Android SDK/build tools and JDK 17
first; the script detects the standard macOS SDK and Homebrew JDK 17 paths when
`ANDROID_HOME` and `JAVA_HOME` are unset. Both local commands regenerate the
gitignored Android project, so do not run them concurrently in the same checkout
or keep manual edits in `apps/mobile/android`.
Concurrent builds are rejected. If a force-killed build leaves a stale lock,
remove `apps/mobile/build-output/.android-build-lock` after confirming no build
is running, then retry.

When a thread is asked to build a dev APK, use this command, wait for successful
completion, and provide a clickable link to the resulting APK. Record the
source commit and any uncommitted changes. For a durable per-thread copy, copy
the APK into `$BB_THREAD_STORAGE` and link that absolute path. Do not publish it
to the public `android-testing` release. Builds use the generated debug signing
key; Android updates require the same key as the installed dev app.

The existing local build retains the regular app identity for smoke tests:

```bash
pnpm exec turbo run build:android:local --filter=@bb/mobile
adb install -r apps/mobile/build-output/bb-android-local.apk
```

This builds an ARM64 APK with an embedded Release JS bundle and the generated
Android debug signing key. It runs without Metro, Firebase, EAS, or production
signing credentials. It is for local testing, not Play distribution. Uninstall
it before installing an app signed with another key (which removes local app
data). For an Intel emulator, append `-- x86_64` to the Turbo command.

Run the mobile backend described below, then `adb reverse tcp:41999 tcp:41999`
so the Android app can reach it at `http://127.0.0.1:41999`. Keep the reverse
mapping active during tests. Android does not share the Mac loopback directly.

Run `pnpm exec turbo run e2e:android --filter=@bb/mobile` with only the intended
Android emulator/device connected. The smoke flow clears this app's local data,
pairs the fixture, sends a message, checks Android back navigation, relaunches,
and opens native device settings. Use a normal embedded build, not
`EXPO_PUBLIC_BB_E2E=1`, so the relaunch step can verify saved profiles.

`e2e/android/keyboard.yaml` uses the same backend and checks repeated keyboard
opening, Back dismissal, draft retention, and sending after dismissal. Run it
with `maestro test apps/mobile/e2e/android/keyboard.yaml` from the repo root.
It clears this app's local data, like the main smoke flow.

`plugins/with-selection-accent.js` sets the Android theme accent used by
WebView selection handles: blue in light mode and pale blue in dark mode.
The single insertion handle is transparent; the caret and two range-selection
handles remain visible. This applies to Android native text fields too and is
separate from the web app's CSS selection highlight.
The Expo prebuild applies it to both framework and AppCompat theme attributes.

On iOS, a left-edge swipe goes back through WebKit's own back-forward
gesture, with its snapshot preview of the previous screen. The page decides
when the swipe is live: with a bridge-6 handshake (`backGesture: true`, iOS
only), it posts `back-gesture` after every navigation and whenever its arming
changes. It arms when a different screen is directly behind in its route
history and no sidebar, drawer, sheet, dialog, popover, menu, select or
lightbox is open. The shell turns on `allowsBackForwardNavigationGestures`
after the page's first `back-gesture` message. Before that message the swipe
stays off, so an older page that never sends it behaves as before. WebKit
records the snapshots for its preview only while that flag is on, so the shell
leaves the flag on and passes the page's arming to
`backForwardNavigationGesturesEnabled`. Each main-frame load start disarms the
swipe until the page reports again. The `react-native-webview`
patch adds that prop. It disables or re-enables the WKWebView's
`UIScreenEdgePanGestureRecognizer`s without removing them, and restores only
the recognizers it disabled. On Android the prop is a no-op: hardware back
still calls `goBack()`, and predictive back stays off. Recheck the prop when
upgrading WebView, since it relies on WebKit installing its back-forward
swipes as screen-edge pan recognizers on the WKWebView.

The `react-native-webview` patch zeroes the Android IME inset before WebView
receives it. `WebViewKeyboardFrame` already resizes the native container for
the keyboard; forwarding that inset lets newer WebViews shrink the visual
viewport a second time during opening. Keep the native keyboard frame around
WebViews when using this patch. System bar and display-cutout insets remain
unchanged. Recheck this patch when upgrading WebView or changing keyboard
ownership; see [Android's inset handling guidance](https://developer.android.com/develop/ui/views/layout/webapps/understand-window-insets).

`e2e/android/connect.yaml` additionally needs the local TLS connect stub started
with `BB_MOBILE_E2E_COOKIE_DOMAIN=stub.localhost`, a
trusted fixture CA and DNS for `stub.localhost`/`other.localhost` on the test
emulator, and `adb reverse tcp:42998 tcp:42998`. It resets the stub and checks
invalid codes, pairing, WebView cookie authentication, relaunch and session
expiry recovery. Chromium rejects the fixture's default `.localhost` cookie
domain; the host-specific override tests one server, not account-wide cookie
sharing across servers. Do not change release TLS validation to run this fixture.

The Hugeicons React Native patch restores missing SVG ellipse/polygon support
(the globe otherwise renders as a circle with a minus sign).

The cookie-library pnpm patch replaces its obsolete JCenter repository and
declares its Android namespace for current Gradle. If adding/changing a native
dependency leaves stale pnpm paths in Android autolinking, regenerate the
ignored native project before rebuilding.

The `react-native-screens` patch skips header updates for detached Android
screens, matching the fix proposed in upstream
[PR #4498](https://github.com/software-mansion/react-native-screens/pull/4498).
It addresses a release-build crash reproduced immediately after pairing on
Android 16. Recheck and remove it when upgrading to a version with the fix.

### Android production setup

The manual `Mobile Android (EAS)` workflow builds preview APKs or production
AABs. It needs the existing `EXPO_TOKEN` and an Android signing key configured
through `pnpm exec eas credentials -p android` in `apps/mobile`. Submission is
opt-in and uploads a draft to the internal Play track; it does not release to
the public. The first Play upload must be completed manually.

Firebase is optional for builds. Place the Android Firebase config in the
gitignored `apps/mobile/google-services.json`, or set `GOOGLE_SERVICES_JSON`
to its absolute path. For EAS, create a file environment variable with that
name in each build environment used (preview/production). `app.config.js`
loads the file when present. Upload the FCM V1 service-account credential to
EAS separately, then rebuild to test push on a device.

For Play uploads, add the GitHub secret `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.
Local EAS Submit reads the gitignored `google-play-service-account.json` in
`apps/mobile`. Register the **Play app-signing certificate**, not only the
upload certificate, in `ASSETLINKS_SHA256_FINGERPRINTS` on the apex and connect
gate. Verify real HTTPS app links after installing the Play-signed build.
The native `bb://` scheme works without those certificates.

Pending credentials do not establish push delivery or verified HTTPS app-link
coverage. Test those separately once Firebase/signing are configured.

### iOS prerequisites

- Xcode 27.1 with an iOS 27.1 simulator runtime (`xcodebuild -downloadPlatform iOS`).
- CocoaPods (`brew install cocoapods`), `export LANG=en_US.UTF-8`.
- For Maestro e2e: `brew install --cask temurin@17` or `brew install openjdk@17`
  plus `brew install mobile-dev-inc/tap/maestro`; the `e2e:ios` script sets
  `JAVA_HOME=/opt/homebrew/opt/openjdk@17` unless already set.

## Develop

```bash
pnpm install                                   # applies patches/react-native-webview@14.0.1.patch
cd apps/mobile
pnpm ios                                       # prebuild + build the dev-client, opens the simulator
EXPO_PUBLIC_BB_SERVER_URL=http://127.0.0.1:<port> pnpm dev   # Metro (dev-client)
```

The iOS Simulator shares the Mac loopback, so `pnpm dev` (repo root) or
`pnpm dev` gives a server URL that works as-is. Physical
phones need a Tailscale Serve URL, bb connect, or a temporary
`BB_SERVER_BIND_HOST=0.0.0.0`.

## E2E (Maestro)

```bash
# terminal 1: deterministic backend (fake provider, fixed port 41999) serving the built web app
pnpm exec turbo run build --filter=@bb/app
BB_MOBILE_E2E_SERVE_APP=1 pnpm --filter @bb/integration-tests e2e:mobile-backend
# terminal 2: Metro (EXPO_PUBLIC_BB_E2E=1 wipes profiles/preferences on every launch)
cd apps/mobile && EXPO_PUBLIC_BB_SERVER_URL=http://127.0.0.1:41999 EXPO_PUBLIC_BB_E2E=1 pnpm dev --port 8082
# terminal 3: flows
cd apps/mobile && pnpm e2e:ios
```

The flows drive the WebView shell. Maestro reads the page through the
WKWebView accessibility tree, so assertions on page content target its text,
not native test ids.
The deterministic backend marks web onboarding complete before seeding threads,
so Android and iOS shell flows start with the thread list available.
`shell-launch.yaml` pairs a Direct server from first run and lands in the
shell with the page rendered; the other shell flows assume it works.
`shell-deep-link.yaml` opens a `bb://` scheme link and a web link for the
saved server: both resolve to the shell route carrying a page path, and
`bb://settings/notifications` still opens the native screen.
`shell-send.yaml` sends a message through the page and reaches the native
device settings from it.
`shell-unreachable-server.yaml` checks that the add-server probe refuses a
server the phone cannot reach, so the shell never loads a dead origin; it
does not use the harness backend.
`shell-connect.yaml` drives bb connect end to end against the stub apex +
gate (`pnpm --filter @bb/integration-tests e2e:mobile-connect-stub`, see
"bb connect" below). It enters the self-hosted apex and server handle in the
first-run form, submits an expired code with the server field's Go key, and
corrects the code in place. It checks the saved profiles in native Servers
settings, opens a thread after the stub expires the session, and verifies that
the same machine received a replacement session.
After the stub revokes the machine, **Pair again** re-pairs the saved profile.
The flow needs the stub started with
`BB_MOBILE_E2E_SIMULATOR=<udid>` once (it installs its root certificate in
that simulator) and drives the stub through `e2e/scripts/connect-stub-control.js`
(plain-HTTP control port 42997).
Flows open `bb://` links through `subflows/open-bb-link.yaml` and pair through
`subflows/pair-direct-server.yaml`; `src/lib/e2e/mobile-e2e-flows.test.ts`
enforces both.
The direct pairing and re-pairing steps tap a static label to dismiss the
keyboard.
Flows cold-start the dev client (`stopApp`) because a warm reload keeps the
last deep link as the initial URL. Without `EXPO_PUBLIC_BB_E2E=1`, open `bb://e2e/reset`
(dev builds) to return the simulator to first run.
Both send flows also use Maestro's `clearState` before launch to clear the
WebView draft that survives `stopApp`. They wait for the software keyboard
and its animation to settle before tapping the enabled Submit button.

### Flows against a Release build (no Metro)

A Release build (`npx expo run:ios --configuration Release --no-bundler
--device <udid>`) embeds the JS bundle and never starts the dev launcher, so
the same flows run without Metro: build it with `EXPO_PUBLIC_BB_E2E=1` (and
`EXPO_PUBLIC_BB_SERVER_URL=http://127.0.0.1:41999`) in the environment — the
Xcode "Bundle React Native code and images" phase inlines `EXPO_PUBLIC_*` at
bundle time — and pass `-e BB_E2E_EMBEDDED_BUNDLE=1` to Maestro.
`e2e/subflows/launch-app.yaml` switches on that variable between the
dev-client deep link and a plain `launchApp`; it is a `-e` variable on
purpose because values in a flow's `env:` block beat `-e`, and `METRO_URL`
lives in every flow's header.
`e2e/scripts/ci-run-flows.sh <udid> <artifacts dir> [flow…]` is what CI runs:
`shell-launch`, `shell-deep-link`, `shell-send`, `shell-unreachable-server`,
one `maestro test` at a time with `--test-output-dir` per flow (screenshots,
logs, JUnit); after a failure it clears the native `bb://` confirmation
before the next flow, and it exits non-zero if any flow failed.
`shell-connect` needs the connect stub, so it runs on its own. `--dev-client`
as the first argument drives a dev client through Metro instead.

## Release (EAS)

The app lives in the EAS project `@bb-team/bb-app` (id in
`app.json` → `extra.eas.projectId`; the Expo slug `bb-app` also names the
dev-client scheme `exp+bb-app://`). Apple team `9QCU24SXK5`, bundle id
`app.getbb.mobile`, App Store Connect app `6803559210`. EAS holds the iOS
credentials (distribution certificate, App Store provisioning profile, APNs
push key); nobody needs a local Xcode signing setup to ship.

- **Log in once**: `pnpm exec eas login` (or `EXPO_TOKEN`). `eas-cli` is a
  pinned devDependency, so use `pnpm exec eas …` from `apps/mobile`.
- **Build profiles** (`eas.json`): `development` (simulator dev client),
  `development-device` (dev client for a physical iPhone; needed for push
  acceptance), `preview` (internal ad-hoc), `production` (App Store /
  TestFlight; `autoIncrement` + `appVersionSource: remote` keep the build
  number on EAS, `version` in `app.json` is the marketing version).
- **Push release check**: confirm the APNs key with `pnpm exec eas credentials
  -p ios`. Use `development-device` for a physical iPhone. Keep the server
  `push-notifications` plugin enabled, and use an HTTPS or bb connect profile.
  Run `bb push-notifications list`. Confirm that it shows a token suffix, not
  a full token.
- **TestFlight by hand**: `pnpm exec eas build -p ios --profile production`,
  then `pnpm exec eas submit -p ios --latest`. The submit profile reads the
  App Store Connect API key from the gitignored `apps/mobile/asc-api-key.p8`
  (key id and issuer id are in `eas.json`); get the `.p8` from a teammate or
  App Store Connect → Users and Access → Integrations → App Store Connect API
  (role App Manager, one-time download). Both commands also work with
  `--non-interactive`.
- **CI**: `.github/workflows/mobile-ios-eas.yml` writes the `.p8` from the
  `ASC_API_KEY_P8` secret, optionally sets `app.json` `version`, and runs
  `eas build -p ios --profile <profile> [--auto-submit]` with
  `EXPO_TOKEN`. EAS builds, then uploads to TestFlight; the job waits for
  both and fails when either fails. Logs are on expo.dev under the project's
  Builds and Submissions (the run summary links them). After a submit, the
  job runs `scripts/testflight-distribute.mjs`, which waits for App Store
  Connect to process the build, submits it for Beta App Review when it has
  none, and adds it to the external group named by the `external_group`
  input (default `External testers`; empty skips the step). Run the script
  by hand with `node scripts/testflight-distribute.mjs --version X.Y.Z
  --build N` from `apps/mobile` with the `.p8` in place.
  Run it alone from the Actions tab ("Mobile iOS (EAS)") or
  `gh workflow run mobile-ios-eas.yml -f profile=production -f submit=true`.
  The nightly `publish-bb-app.yml` calls the same workflow after the npm
  nightly publish with an empty `version`, so every nightly keeps the
  marketing version committed in `app.json` and only the EAS build number
  moves. This is deliberate: TestFlight needs a Beta App Review for the
  first build of each new marketing version, and later builds of the same
  version skip it. Bump `app.json` `version` only when you want a new
  review, for example for a store release. Repo
  secrets: `EXPO_TOKEN` (a robot token from the `bb-team` Expo org) and
  `ASC_API_KEY_P8` (the `.p8` contents).
- The `react-native-webview` pnpm patch and the `lightningcss` override ship
  with the repo and apply on EAS; builds need an EAS image with Xcode 27.x
  (the iOS 27 SDK) for iPhone Duo.
- Universal links need the signed app's team id in the AASA the connect gate
  serves (`packages/connect-db/src/app-links.ts`) and a physical-device
  check against `https://<handle>.getbb.app/threads/…`. Android signing
  (`eas credentials -p android`, FCM V1, `ASSETLINKS_SHA256_FINGERPRINTS`)
  is still open.
- `eas update` (JS-only fixes over the air) is deferred: `expo-updates` is
  not installed, so the profiles define no update channels.

## TestFlight testers

**Internal testers** need no Apple review. A build reaches the group as soon as
App Store Connect finishes processing it, usually within 30 minutes. The group
`bb team` exists and the nightly feeds it.

**External testers** need a Beta App Review on the first build of each
marketing version, and Apple usually auto-approves later builds of that
version. The nightly keeps one marketing version for this reason (see "CI"
above). Apple offers "Automatically distribute builds" only for internal
groups, so the CI distribute step adds each submitted build to the external
group through the App Store Connect API. Before a build can go to an external
group, App Store Connect needs all of this:

- **Test Information** (`betaAppLocalizations`): a feedback email, a beta
  description, and the privacy policy URL <https://getbb.app/privacy>. Per
  build, a "What to test" note.
- **Beta App Review Details** (`betaAppReviewDetail`): contact first name, last
  name, phone, and email. Apple uses these, testers never see them.
- **A way for the reviewer to use the app.** This is the part that fails. bb
  opens on "Add server", and a reviewer has no bb server, so without help they
  cannot get past the first screen and will reject the build. Neither real
  path works for a reviewer: a bb server's API is unauthenticated and runs
  commands, so it cannot be on the internet, and connect pairing codes are
  single-use and expire in ten minutes. Give them the **demo server** instead:
  `apps/demo-server` is a Cloudflare Worker that serves the web app shell, sidebar plugin frontends, and API
  from fixed data, runs nothing, and isolates each client address. Build it
  with `pnpm exec turbo run build --filter=@bb/demo-server`, then deploy it
  with `pnpm --filter @bb/demo-server exec wrangler deploy`, and rehearse the review notes
  below before every submission. Disclose it in the notes: a disclosed demo
  mode is sanctioned by guideline 2.1.

Review notes template — keep it literal, and assume the reviewer knows nothing
about coding agents:

```text
bb is a client for a bb server that a developer runs on their own computer.
The app has no accounts of its own, so we have prepared a demo server for
you. It serves sample conversations and scripted replies; it does not run a
real coding agent.

1. Open the app. It shows "Connect to a bb server".
2. In "Server URL", enter: https://bb-demo-server.sawyer-7bb.workers.dev
3. Tap "Connect".
4. The app shows a list of conversations. Open any of them to read it.
5. Browse the sample conversations. No credentials or pairing code are needed.

Write to <EMAIL> if the server does not respond.
```

The same demo URL and connection steps apply to Google Play app access
instructions. No sign-in or pairing code is needed. See
[the demo server README](../demo-server/README.md) for build, local verification,
and deployment steps. Verify the deployed shell with the actual store build
before submitting either platform.

Rehearse it before submitting: hand a colleague a phone that has never run bb,
give them only these notes, and check that they reach a thread.

The nightly keeps the marketing version in `app.json` and lets the EAS build
number tell nightlies apart, because a new version string triggers a fresh
Beta App Review and another build of the same version usually does not.
