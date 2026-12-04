# KRISHNA Gold & Silver — Indore Market Rates

Native Android (Kotlin + Jetpack Compose) and Firebase starter for the KRISHNA Gold & Silver application, presenting **Indore local market rates**.

## Current direction (decided 2026-12-04)

- Product requirement: **Indore local market gold and silver BUY/SELL rates**.
- IBJA is **not** the product. IBJA publishes an India-wide benchmark with no city-wise rates, and it must not be presented as an Indore dealer quote. The earlier IBJA preparation is kept in `docs/` as historical record only.
- Rate source: **admin/shop-maintained KRISHNA Indore rate**. The owner reports the Firestore work complete (2026-12-04); it is not verifiable from this machine, which has no Firebase CLI or credentials.
- Live rates: **not available; no market value is fabricated anywhere in this repository**.
- App display: demo zeros render as `—`; the app has never shown a real Indore rate in this copy.

## Why today's rate does not appear (checked 2026-12-04)

`publicRates/current` **does not exist** in project `krishna-golds` (Firestore REST returns `404 NOT_FOUND`), `rateHistory` is empty, and `publishRates` on `us-central1` returns 404 — the functions are not deployed. The app is behaving correctly: it shows `—` and `● NO RATE TODAY` because nothing has been published. Rate cards appear only after all three steps below are done.

1. `firebase deploy --only functions,firestore:rules`
2. give the owner account the `admin: true` custom claim
3. call `publishRates` (or its future admin screen) to write today's board

The app listens with a Firestore snapshot listener, so the board appears immediately after the write.

## Where Indore rates would come from

IBJA's own documentation confirms it supplies no city-level prices, so Indore rates need a different source. The chosen path is the first option below; the second remains available later behind the same data contract:

1. **Admin/shop-maintained rates** (no licence, available now). An authorised KRISHNA user enters Indore BUY/SELL per purity; the value is published server-side with a timestamp and shown in the app clearly labelled as KRISHNA's Indore rate. Recommended first step, and a viable phase 0 is publishing through the Firebase console with no code change.
2. **A licensed Indore dealer feed.** Requires a vendor, contract and written redistribution permission before any integration work is meaningful.

Option A is the current decision. Only real published values may be shown — never a placeholder or an invented number.

## What already exists

**Android app** — single-activity Compose UI (Rates, Calculator, History, Settings tabs):

- Rate cards are already **BUY / SELL per product** in ₹/10g (gold) and ₹/kg (silver) — the shape Indore rates need, and the shape IBJA could not supply.
- Reads Firestore `publicRates/current` with a `rates` array of `{id, name, buy, sell, unit}` plus `updatedAt`.
- Zero values render as `—`, so the demo state is visibly empty rather than fake.
- Header badge is session-based: `● LIVE · AM|PM` when the published board's `rateDate` is today in IST (the app's `publicRates/current` is always the newest board the backend accepted, so it is the latest published session); `● STALE · AM` after the 12:00 IST PM-session cutoff while only the AM board exists (legacy boards with no `session` field are treated as AM, so they also go stale); `● STALE · session` with the original timestamp when the board is from an earlier date; `● NO RATE TODAY` when nothing is published.
- Calculator has no hardcoded price: the 999 per-10g field starts empty and the result shows `—` until a rate is typed; purity chips are 999 / 995 / 916 / 750 / 585.
- Product rows are GOLD 999 / 995 / 916 / 750 / 585 and SILVER 999.
- History tab reads `rateHistory` snapshots (newest first, `limit(30)`, ordered by `updatedAt`) and renders each published date+session board with its own timestamp and rate rows — it no longer repeats the current cards. Loading, empty (`No published rate board yet`) and failed-read states are shown explicitly; no chart yet.
- The Rates tab has a gold-prediction video card that opens YouTube (`ACTION_VIEW`, so the YouTube app runs it when installed). By default it opens a verified Hindi gold-prediction video (`YOUTUBE_GOLD_VIDEO` in `MainActivity.kt`). `refreshGoldVideo` (daily 07:00 IST) replaces it with the most-watched relevant Hindi prediction video of the last 7 days when `YOUTUBE_API_KEY` is set — only above a view floor (`YOUTUBE_MIN_VIEWS`, default 5000) and, when `YOUTUBE_ALLOWED_CHANNELS` is configured, only from an allowlisted channel — writing `appContent/goldVideo` with `source: "auto"` and its `thumbnailUrl` (the card shows that still); a manually pinned document (`source` absent or `manual`) is never overwritten — see [docs/FORECAST.md](docs/FORECAST.md#gold-prediction-video-card).
- A "Powered by" footer sits above the bottom navigation with the BAMANIA'S TECH logo (`app/src/main/res/drawable/tech_bamanias.webp`) in a small white chip.
- No Firebase Authentication, custom claims or App Check is implemented anywhere in the app.

**Backend** — `functions/index.js` + `functions/rateValidation.js` (the `functions/` directory `firebase.json` deploys):

- `publishRates` is implemented: rejects any caller without the server-managed `admin === true` claim, validates the board (real date not in the future, session `AM`/`PM`/`FULL_DAY`, 1–20 rows, unique ids, positive prices in an allowed unit, 2-decimal rounding), then in **one transaction** writes `publicRates/current`, the immutable snapshot `rateHistory/{rateDate}_{session}` and an `adminAuditLogs` record.
- Re-publishing the same date and session is rejected as `already-exists`; a board older than the current one is rejected as `failed-precondition`, so the app never moves backwards in time.
- `rateFreshnessMonitor` (`functions/rateMonitor.js` + a 30-minute IST schedule) is the only scheduled job. It is **read-only**: it reads `publicRates/current` and its `rateHistory/{rateDate}_{session}` snapshot, flags a missing AM/PM board, a stale or future-dated board, empty/zero/duplicate/invalid rate rows and a missing or mismatched snapshot, then writes the run to `rateMonitorLogs`. It never writes a rate.
- `rateForecastJob` (`functions/forecast.js` + `functions/marketData.js` + `functions/aiNarrative.js`, every 6 hours IST) writes the 3–7 day outlook to `rateForecasts/latest`: it reads the published `rateHistory` boards plus live international closes (COMEX gold/silver, DXY, USD/INR, US 10Y) and computes the projection in code — the model never supplies a price. Reasons are generated in Hindi from those numbers; an optional AI call (`AI_API_KEY`/`AI_BASE_URL`/`AI_MODEL`) only adds an explanation. With no published board the document is `no_published_rates` and shows percent direction only. See [docs/FORECAST.md](docs/FORECAST.md).
- **Alert delivery is done by code** (`functions/rateAlerter.js`): each newly raised issue is POSTed to the webhook in `ALERT_WEBHOOK_URL` (Slack, Discord, Google Chat or any JSON endpoint; optional bearer token), marked `delivered: true` in its alert document, and retried on the next run if the POST failed. A missing webhook is reported as an error instead of being dropped silently. The same outcome goes to Cloud Logging at ERROR severity, so a log-based alert policy is an optional second channel rather than the only one.
- The implemented code lives in `functions/`, exactly where `firebase.json` points (`"source": "functions"`), so `firebase deploy` picks up this version. The stale `functions/index.js` from `functions.zip` (with `METALS_API_KEY` and the `unimplemented` throw) has been replaced and no root copy remains.

**Firestore rules** — `publicRates` and `rateHistory` are public-read / client-write-denied; `users/{uid}` is limited to an explicit allowlist (`displayName`, `phone`, `language`, `city`) with type and length checks, so `role`/`admin`/custom-claim fields cannot be self-assigned; `adminAuditLogs` and `providerRuns` are closed to clients; `rateForecasts` is public-read / client-write-denied.

**Repository state** — this copy is a git repository on `main` tracking `origin` (`drnarayanbamania-del/Krishna-gold-and-silver-rate`); the GitHub Actions workflow builds a debug APK on every push to `main`.

## Required next steps

1. Confirm the purity list, units and whether BUY/SELL is one quote per session (source itself is decided: admin-entered).
2. Set `ALERT_WEBHOOK_URL` in `functions/.env.krishna-golds` (copy `functions/.env.example`) so monitor alerts actually reach the owner, then confirm one delivery. Without it the monitor still runs and logs, but nobody is notified.
3. Set the `admin` custom claim for the owner account and add the in-app admin publish screen (the callable writer and audit log already exist).
4. Validate the Android build (needs JDK 17 + Android SDK), then produce a signed release build.
5. Obtain explicit approval before Firebase deployment, merge, or public release.

## Build and verification status

The GitHub Actions workflow extracts `app.zip` and `functions.zip`, copies `ci/app.build.gradle.kts` over `app/build.gradle.kts`, and runs `gradle --no-daemon :app:assembleDebug`. That file currently reads identically to `app/build.gradle.kts`, so the override is a no-op — but no build has been executed, and a debug APK is not a signed production release.

**Permanent APK download (release asset).** Every run also keeps a 14-day Actions artifact, which is
too short to share. So a push carrying a `v*` / `apk-*` tag, or a manual **Run workflow**, publishes
the same `app-debug.apk` as an asset on a pre-release named after that tag (manual runs without a tag
use `apk-<short sha>`):

```
git tag v1.0.0-debug && git push origin v1.0.0-debug
→ https://github.com/drnarayanbamania-del/Krishna-gold-and-silver-rate/releases/download/v1.0.0-debug/app-debug.apk
```

Plain branch pushes only attach the expiring artifact, so routine commits do not create releases.
Re-running a build for an existing tag overwrites that tag's asset, so the link stays stable.

Locally the build cannot be run on the current machine: there is no JDK, no Android SDK and no `firebase` CLI. Only the Node source was verified (`node --check` on `functions/index.js`, `rateMonitor.js`, `rateValidation.js`, `rateAlerter.js`, `forecast.js`, `marketData.js` and `aiNarrative.js`; 19 assertion checks over the alert module against a fake `fetch`; and forecast assertions against live Yahoo Finance closes plus synthetic boards, covering the contract, the rupee-anchor, the no-published-rates and the no-market-data paths). The Kotlin changes in `app/src/main/java/com/krishna/bullion/MainActivity.kt` were statically reviewed only, never compiled, the deployed schedules were never run, and no AI commentary has been produced yet (no key configured).

## UI preview on localhost

`preview/index.html` is a static mirror of the Compose UI (phone frame, rate cards, forecast,
video card) with **sample numbers** — it does not read Firestore and is not the Android app.

```bash
node preview/serve.js          # → http://127.0.0.1:5173/
PORT=8080 node preview/serve.js # another port
```

No install or build step: `preview/serve.js` uses Node built-ins only and binds to `127.0.0.1`
(never `0.0.0.0`), so nothing is exposed on the network. Stop it with Ctrl+C. It serves the
`preview/` folder as-is, so editing `preview/index.html` and reloading the browser is enough.
To view the real app, build the APK (see CI) and install it on a device.

## Documentation

- [Indore rates plan](docs/INDORE_RATES_PLAN.md) — current direction, data contract, proposed design
- [Firestore seed script](docs/FIRESTORE_SEED.md) — `appContent/goldVideo` aur pehla rate board credentials se likhna (`functions/scripts/seedFirestore.js`)
- [Free-plan scheduled jobs](docs/FREE_PLAN_JOBS.md) — Blaze ke bina video refresh, forecast aur freshness monitor GitHub Actions se chalana (`functions/scripts/runJob.js`)
- [Forecast method and deploy](docs/FORECAST.md) — 3–7 day outlook, inputs, AI commentary, and why today's rate is missing
- [Indore finalization status](docs/INDORE_FINALIZATION_STATUS.md) — what is done, what remains before release
- Superseded background: [IBJA provider plan](docs/IBJA_PROVIDER_IMPLEMENTATION_PLAN.md), [IBJA source audit](docs/IBJA_SOURCE_AUDIT.md), [IBJA finalization status](docs/IBJA_FINALIZATION_STATUS.md)

## Architecture

Firestore (server-written rate documents) → Android app. Provider or admin credentials must never live in the Android app; only trusted server code may write rates. Admin privileges must use server-managed Firebase custom claims, never user-editable profile fields.

## Safety

No rate, subscription or dealer quote is embedded in this repository. No Firebase deployment or public publication is authorised by this preparation work.
