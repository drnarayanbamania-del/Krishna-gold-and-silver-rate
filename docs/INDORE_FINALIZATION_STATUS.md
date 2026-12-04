# Indore Rates — Finalization Status

Date: 2026-12-04
Status: **Backend publisher, profile rules, Android presentation (including History), the read-only freshness monitor and its webhook alert delivery implemented (2026-12-04). Webhook configuration, admin UI and build validation remain open.**

## Decision record

- Product: **Indore local market** gold and silver BUY/SELL rates.
- Source: **admin/shop-maintained KRISHNA Indore rate** (Option A of the plan). The licensed-dealer-feed option (B) stays available later behind the same data contract, so the app would not need to change.
- IBJA: dropped. It publishes an India-wide benchmark with no city rates and cannot be presented as an Indore quote. The three `IBJA_*` documents are marked superseded and kept as historical record.

## Completion reported by the owner

- Firestore setup and rate publishing are reported **complete** as of 2026-12-04.

This is an owner report, not verified here: this machine has no `firebase` CLI, no project credentials, and the workspace has **no git repository**, so the deployed rules, the live documents and the published values could not be inspected. Treat the Firestore side as done pending a one-time confirmation in the Firebase console (project `krishna-golds`): the `publicRates/current` document exists with a `rates` array and `updatedAt` timestamp.

## Verified in the repository (static review)

- The app listens to `publicRates/current` and expects `rates: [{id, name, buy, sell, unit}]` plus `updatedAt`; zero or missing values render as `—`, never as fake prices.
- The app contains **no** Firebase Authentication, custom claims or App Check.
- Header badge is driven by real freshness (`● LIVE` / `● STALE` + IST timestamp / `● NO RATE TODAY`) instead of the old always-on `● MARKET`.
- Calculator has no hardcoded price default; it renders `—` until a 999 rate is entered, and its purity chips are 999 / 995 / 916 / 750 / 585.
- History tab is driven by the `rateHistory` collection (`orderBy(updatedAt, DESC)` + `limit(30)`) and shows each snapshot's `rateDate`/`session`/`updatedAt` with its own rate rows, plus loading, empty and read-failure states.
- `functions/index.js` implements the admin-gated `publishRates` writer (see Completed below) and the read-only `rateFreshnessMonitor` schedule (below); the old every-five-minutes `refreshRatesSchedule` placeholder has been deleted.
- Rules: `publicRates` and `rateHistory` are public-read / client-write-denied; `users/{uid}` is restricted to the `displayName`, `phone`, `language`, `city` allowlist with type/length checks; `adminAuditLogs` and `providerRuns` deny all client access.
- `firebase.json` points at `functions/`, which now exists in the tree and holds the implemented `index.js` + `rateValidation.js`; the old `functions.zip` code has been replaced.

## Completed in this pass (2026-12-04)

- **`publishRates` writer** (`functions/index.js` + `functions/rateValidation.js`): admin custom-claim gate, payload validation (real date not in the future in IST, session `AM`/`PM`/`FULL_DAY`, 1–20 unique rows, positive finite prices ≤ 1,00,00,000, unit restricted to `₹/10g` and `₹/kg`, 2-decimal rounding), then one transaction writing `publicRates/current`, `rateHistory/{rateDate}_{session}` and an `adminAuditLogs` entry.
- **Idempotency and ordering**: duplicate date+session is rejected (`already-exists`); a board older than the current one is rejected (`failed-precondition`).
- **`users/{uid}` rules**: explicit field allowlist plus type/length checks; `role`, `admin` or claim-like fields can no longer be self-assigned.
- **Deploy layout**: `functions.zip` was extracted into `functions/`, the root copies were moved in and removed, and `functions/package.json` (`firebase-admin` ^13.4.0, `firebase-functions` ^6.4.0) is unchanged — `firebase.json` now deploys exactly the reviewed code. The duplicate root `package.json` was deleted, so `functions/package.json` is the only Node manifest in the tree; run `npm install` and `npm run deploy` (or `firebase deploy`) from `functions/`.
- **Verification**: `node --check` on both files and 40+ assertions over the validation helpers pass. The Firestore transaction and rules have **not** been exercised (no emulator, JDK or `firebase` CLI on this machine).

### Android presentation (items 1–3, `app/src/main/java/com/krishna/bullion/MainActivity.kt`)

- **Freshness badge (session-based)**: `rateDate`, `session` and `updatedAt` are read from `publicRates/current` and compared against today in IST. Because the backend rejects an older `rateDate`/`session`, `current` is always the latest published session, so today's board shows `LIVE` (green) with its session (`· AM` / `· PM`), an earlier board shows `STALE` (amber) with the original `dd MMM yyyy, hh:mm a` timestamp under the badge, and no board shows `NO RATE TODAY` (red). **Session cutoff**: the PM session is expected from **12:00 IST** (`PM_SESSION_START_MINUTE_IST`), so an AM board for today turns `STALE · AM` at/after 12:00 IST until the PM board is published; a PM or `FULL_DAY` board is always `LIVE` for that day. Only `PM` and `FULL_DAY` are exempt from the cutoff: a board with no `session` field (written before the field existed) or an unrecognised value is treated as AM, so it cannot keep claiming `LIVE` after 12:00 IST. The rates card `Last update` line includes the same timestamp and session.
- **Calculator default removed**: the 999-rate field starts empty and the estimated value shows `—` until both weight and rate parse as numbers, so no invented ₹72,000 reference price can be mistaken for a market quote.
- **Purity list**: product rows are GOLD 999, 995, 916, 750, 585 and SILVER 999 (the non-standard 20KT row is gone); calculator chips are 999 / 995 / 916 / 750 / 585 and the factor is `purity / 999` because the entered rate is a 999 per-10g rate.
- **Not verified**: no Kotlin compile or Android build was run — this machine has no JDK 17 and no Android SDK. Only a static read of the edited file was done.

### Scheduled refresh removed (backend)

- `refreshRatesSchedule` (`onSchedule('every 5 minutes')`) and the `firebase-functions/v2/scheduler` import are deleted from `functions/index.js`; that was the only scheduled export, so the deployment now publishes rates only through the admin callable. On the next `firebase deploy` the previously deployed schedule function should be removed (confirm the CLI's delete prompt or pass `--force`).
- Nothing replaced it: there is no polling because the rate source is an admin, not a provider feed.

### Read-only freshness monitor (backend)

- **`functions/rateMonitor.js`** (pure, no Firebase imports): `istClock()` (Asia/Kolkata date/minute/HH:mm via a fixed +05:30 offset), `expectedSession()` (PM from 12:00 IST, matching the app badge cutoff), and `evaluateBoard({ current, snapshot, now })`, which returns `freshness`, `expectedSession`, `waiting` and a list of `{ code, message, alert }` issues.
- **Detected issues**: `MISSING_BOARD` (nothing published after the 11:00 IST AM deadline), `MISSING_PM_BOARD` (today's board is still AM/legacy after 12:00 IST), `STALE_BOARD`, `FUTURE_DATED_BOARD`, `BOARD_WITHOUT_DATE`, `EMPTY_RATES`, `INVALID_PRICE` (buy/sell missing or ≤ 0), `DUPLICATE_ID`, `INVALID_UNIT`, `SNAPSHOT_MISSING`, `SNAPSHOT_MISMATCH`, `SNAPSHOT_UNVERIFIABLE` (reported, never escalated).
- **`exports.rateFreshnessMonitor`** in `functions/index.js`: `onSchedule({ schedule: 'every 30 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 })`. It performs at most three reads (current board, its snapshot, nothing else) and writes only monitor documents.
- **Never writes rates**: `publicRates`/`rateHistory` are untouched; the function only creates `rateMonitorLogs/{YYYYMMDD-HHmm}` run logs and one `rateMonitorLogs/alert-{date}-{code}` marker per issue per IST day (dedupe via `create()`, so a 30-minute schedule cannot spam).
- **Owner alerting (code delivery)**: `functions/rateAlerter.js` POSTs each newly raised issue to the webhook configured in `ALERT_WEBHOOK_URL`; nothing depends on someone opening the Cloud Logging console or attaching a policy. The alert document in `rateMonitorLogs` records `delivered`, `deliveredAt`, `deliveryChannel`, `deliveryAttempts` and `lastDeliveryError`, so delivery is auditable and retryable.
- **Rules**: `rateMonitorLogs` denies all client read/write (`firestore.rules`), so the log and the delivery state are server-only.
- **Verification**: `node --check` on the functions files, 29 assertions over `evaluateBoard` (early-morning waiting state, missing board, AM after cutoff, legacy board without session, PM live, stale, future-dated, snapshot missing/mismatch, empty rows, zero price, bad unit, duplicate id, exact-match case) and 19 assertions over `rateAlerter` (channel detection, config parsing and clamping, message/payload shape per channel, bearer header, non-2xx, network error, abort timeout, missing URL) pass. The scheduled job itself was neither deployed nor run, and no real webhook was called (no `firebase` CLI/emulator/credentials on this machine).

### Alert delivery (implemented 2026-12-04)

`functions/rateAlerter.js` is a dependency-free sender (global `fetch`, injectable for tests) used by `rateFreshnessMonitor`. It never writes a rate; it only reports. Per run:

1. For each issue flagged `alert: true`, the monitor looks up `rateMonitorLogs/alert-{istDate}-{code}`. The document is created once per issue per IST day, so a 30-minute schedule cannot spam the owner.
2. If that document is already `delivered: true`, nothing is sent. Otherwise the alert is POSTed to `ALERT_WEBHOOK_URL` and the document is updated with the outcome.
3. A failed POST (non-2xx, DNS/TLS error, 10 s timeout) stays `delivered: false` and is retried on the next run until the webhook accepts it. If no webhook is configured, the run log shows `alertChannel: 'none'` and the function logs an explicit `NOT DELIVERED` error instead of failing silently.

Supported targets (`ALERT_WEBHOOK_CHANNEL` optional; the URL is auto-detected):

| Channel | URL shape | Body sent |
| --- | --- | --- |
| Slack | `https://hooks.slack.com/services/…` | `{text}` |
| Discord | `https://discord.com/api/webhooks/…` | `{content}` |
| Google Chat | `https://chat.googleapis.com/v1/spaces/…` | `{text}` |
| Generic | any HTTPS endpoint | `{text, source, alert, monitor, rateValuesIncluded:false}` |

`ALERT_WEBHOOK_TOKEN` (optional) is sent as `Authorization: Bearer …` for an endpoint behind its own auth. The message contains the issue code and text, the board date/session, the IST check time, the expected session and the optional `ALERT_LABEL`; it carries no rate values.

### History tab (item 4, `app/src/main/java/com/krishna/bullion/MainActivity.kt`)

- New `HistoryBoard(rateDate, session, updatedAtMillis, rates)` model and a second snapshot listener on `rateHistory` sorted by `updatedAt` descending, capped at 30 documents; it is removed in the same `onDispose` as the rates listener.
- Each card shows the snapshot's date and session with its publish time, then that snapshot's rate rows in a slightly lighter container (`RateCard` gained an optional `container` colour).
- `rateDate`/`session` fall back to the document id (`{date}_{session}`) for older boards that lack those fields; documents without a usable `rates` array are skipped instead of rendered empty.
- Explicit states: loading (`Loading published sessions…`), empty (`No published rate board yet…`) and failure (`History unavailable — could not read published snapshots`). The tab no longer reuses the current cards.
- Docs/backend impact: none — `rateHistory` is already public-read in `firestore.rules`, and `publishRates` already writes one snapshot per date+session in the same transaction. Single-field ordering needs no composite index.
- **Not verified**: no compile or Android build; the query has not been run against the live `rateHistory` collection.

## What must be set before deploying alert delivery

1. **Create the webhook** and copy its URL: a Slack incoming webhook, a Discord channel webhook, a Google Chat space webhook, or any HTTPS relay that accepts a JSON `POST`. No provider account, key or extra npm package is needed for these.
2. **Put the URL in the function environment**, not in the repository:
   ```bash
   cd functions
   cp .env.example .env.krishna-golds   # project id: krishna-golds
   # edit .env.krishna-golds: ALERT_WEBHOOK_URL=https://…
   ```
   The Firebase CLI uploads `.env` / `.env.<projectId>` from the `functions/` directory at deploy time and exposes the values to the function as `process.env`. Keep the file out of version control; anyone with the URL can post into that chat. If you want the URL stored in Secret Manager instead, add it there and declare `secrets: ['ALERT_WEBHOOK_URL']` in the `onSchedule` options — the code reads the same environment variable.
3. **Deploy** (scheduler functions require the Blaze plan):
   ```bash
   npx firebase deploy --only functions:rateFreshnessMonitor
   ```
   The first deploy also asks to delete the old scheduled function that no longer exists; approve the prompt (or pass `--force`).
4. **Confirm one delivery** before relying on it: in the Firebase console open Cloud Scheduler and run `rateFreshnessMonitor` once (`Run now`), or wait for the next 30-minute tick. Then check that the configured chat/endpoint received the message and that the matching `rateMonitorLogs/alert-{date}-{code}` document shows `delivered: true` with no `lastDeliveryError`. `firebase functions:log --only rateFreshnessMonitor` shows the same outcome.
5. **Optional second channel**: because the function still logs the outcome at ERROR severity, a Cloud Logging log-based alert policy on `rateFreshnessMonitor` can additionally email/SMS the owner. It is no longer required for delivery.

## Still open before release

| # | Item | Where |
| --- | --- | --- |
| 1 | Configure `ALERT_WEBHOOK_URL` and confirm one real alert delivery (steps above) | Firebase env + owner |
| 2 | Set the `admin` custom claim and add the in-app admin publish screen | Auth + Android |
| 3 | Validate the Android build (JDK 17 + Android SDK) and produce a signed release | Build |
| 4 | Explicit approval before Firebase deployment, merge or publication | Owner |

## Not performed in this finalization

- No rate values entered or fabricated.
- No build executed (no JDK, no Android SDK, no `firebase` CLI on this machine); the Kotlin edit is statically reviewed only.
- No `functions/node_modules` install and no `firebase deploy`.
- No deployment.

## Release decision

Documentation is final and internally consistent with the code as it stands. **The app is not production ready** until the four open items above are complete and explicit release approval is given. The Firestore side being complete removes the licensing and provider-access blockers that previously gated the project; what remains is presentation correctness, the admin write path, and build validation.
