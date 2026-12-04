# KRISHNA Gold & Silver — Indore Market Rates

Native Android (Kotlin + Jetpack Compose) and Firebase starter for the KRISHNA Gold & Silver application, presenting **Indore local market rates**.

## Current direction (decided 2026-12-04)

- Product requirement: **Indore local market gold and silver BUY/SELL rates**.
- IBJA is **not** the product. IBJA publishes an India-wide benchmark with no city-wise rates, and it must not be presented as an Indore dealer quote. The earlier IBJA preparation is kept in `docs/` as historical record only.
- Rate source: **admin/shop-maintained KRISHNA Indore rate**. The owner reports the Firestore work complete (2026-12-04); it is not verifiable from this machine, which has no Firebase CLI or credentials.
- Live rates: **not available; no market value is fabricated anywhere in this repository**.
- App display: demo zeros render as `—`; the app has never shown a real Indore rate in this copy.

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
- No Firebase Authentication, custom claims or App Check is implemented anywhere in the app.

**Backend** — `functions/index.js` + `functions/rateValidation.js` (the `functions/` directory `firebase.json` deploys):

- `publishRates` is implemented: rejects any caller without the server-managed `admin === true` claim, validates the board (real date not in the future, session `AM`/`PM`/`FULL_DAY`, 1–20 rows, unique ids, positive prices in an allowed unit, 2-decimal rounding), then in **one transaction** writes `publicRates/current`, the immutable snapshot `rateHistory/{rateDate}_{session}` and an `adminAuditLogs` record.
- Re-publishing the same date and session is rejected as `already-exists`; a board older than the current one is rejected as `failed-precondition`, so the app never moves backwards in time.
- `rateFreshnessMonitor` (`functions/rateMonitor.js` + a 30-minute IST schedule) is the only scheduled job. It is **read-only**: it reads `publicRates/current` and its `rateHistory/{rateDate}_{session}` snapshot, flags a missing AM/PM board, a stale or future-dated board, empty/zero/duplicate/invalid rate rows and a missing or mismatched snapshot, then writes the run to `rateMonitorLogs`. It never writes a rate.
- **Alert delivery is done by code** (`functions/rateAlerter.js`): each newly raised issue is POSTed to the webhook in `ALERT_WEBHOOK_URL` (Slack, Discord, Google Chat or any JSON endpoint; optional bearer token), marked `delivered: true` in its alert document, and retried on the next run if the POST failed. A missing webhook is reported as an error instead of being dropped silently. The same outcome goes to Cloud Logging at ERROR severity, so a log-based alert policy is an optional second channel rather than the only one.
- The implemented code lives in `functions/`, exactly where `firebase.json` points (`"source": "functions"`), so `firebase deploy` picks up this version. The stale `functions/index.js` from `functions.zip` (with `METALS_API_KEY` and the `unimplemented` throw) has been replaced and no root copy remains.

**Firestore rules** — `publicRates` and `rateHistory` are public-read / client-write-denied; `users/{uid}` is limited to an explicit allowlist (`displayName`, `phone`, `language`, `city`) with type and length checks, so `role`/`admin`/custom-claim fields cannot be self-assigned; `adminAuditLogs` and `providerRuns` are closed to clients.

**Repository state** — this copy contains **no git repository**, so the branch and commit references in the older docs cannot be verified here.

## Required next steps

1. Confirm the purity list, units and whether BUY/SELL is one quote per session (source itself is decided: admin-entered).
2. Set `ALERT_WEBHOOK_URL` in `functions/.env.krishna-golds` (copy `functions/.env.example`) so monitor alerts actually reach the owner, then confirm one delivery. Without it the monitor still runs and logs, but nobody is notified.
3. Set the `admin` custom claim for the owner account and add the in-app admin publish screen (the callable writer and audit log already exist).
4. Validate the Android build (needs JDK 17 + Android SDK), then produce a signed release build.
5. Obtain explicit approval before Firebase deployment, merge, or public release.

## Build and verification status

The GitHub Actions workflow extracts `app.zip` and `functions.zip`, copies `ci/app.build.gradle.kts` over `app/build.gradle.kts`, and runs `gradle --no-daemon :app:assembleDebug`. That file currently reads identically to `app/build.gradle.kts`, so the override is a no-op — but no build has been executed, and a debug APK is not a signed production release.

Locally the build cannot be run on the current machine: there is no JDK, no Android SDK and no `firebase` CLI. Only the Node source was verified (`node --check` on `functions/index.js`, `rateMonitor.js`, `rateValidation.js` and `rateAlerter.js`, plus 19 assertion checks over the alert module against a fake `fetch`); the Kotlin changes in `app/src/main/java/com/krishna/bullion/MainActivity.kt` were statically reviewed only, never compiled, and the deployed schedule plus a real webhook POST were never run.

## Documentation

- [Indore rates plan](docs/INDORE_RATES_PLAN.md) — current direction, data contract, proposed design
- [Indore finalization status](docs/INDORE_FINALIZATION_STATUS.md) — what is done, what remains before release
- Superseded background: [IBJA provider plan](docs/IBJA_PROVIDER_IMPLEMENTATION_PLAN.md), [IBJA source audit](docs/IBJA_SOURCE_AUDIT.md), [IBJA finalization status](docs/IBJA_FINALIZATION_STATUS.md)

## Architecture

Firestore (server-written rate documents) → Android app. Provider or admin credentials must never live in the Android app; only trusted server code may write rates. Admin privileges must use server-managed Firebase custom claims, never user-editable profile fields.

## Safety

No rate, subscription or dealer quote is embedded in this repository. No Firebase deployment or public publication is authorised by this preparation work.
