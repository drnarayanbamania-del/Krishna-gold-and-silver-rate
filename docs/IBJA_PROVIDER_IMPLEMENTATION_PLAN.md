# IBJA Provider Integration Plan — KRISHNA Gold & Silver

> **Superseded (2026-12-04):** the product requirement changed to Indore local market rates. IBJA is no longer the selected direction — see [Indore rates plan](INDORE_RATES_PLAN.md). This document is kept as historical record and is not current guidance.

Status: Planning / access pending  
Target branch: feature/indore-auto-rates  
Base branch: fix/jvm-target-17  
Production branch: main (must remain untouched)

## 1. Confirmed product decision

- Provider: Official IBJA Gold & Silver Rates API.
- API access: Not yet subscribed; no credentials are available.
- Refresh mode: Automatic, twice-daily session-aware fetch.
- App requirement: Indore-facing Android app with current rates, rate history, and secure admin monitoring.

## 2. Provider constraints verified from IBJA's published documentation

1. IBJA publishes India-wide benchmark rates, not state-wise or city-wise prices. These values must not be labelled as an Indore jeweller's actual buy/sell quote.
2. Published products include Gold 999, 995, 916, 750, 585 and Silver 999.
3. Rates are published in two daily sessions, opening and closing, around 12:30 and 18:30 IST. No rates are published on Saturdays, Sundays and public/bank holidays.
4. Rates exclude GST and making charges. The published methodology describes import duty/customs treatment; the app must display the provider's exact tax basis and must not silently add tax.
5. The API is paid, has a minimum one-year subscription, and test/UAT access may be provided after written confirmation of intent to subscribe.
6. IBJA says subscribed data may be stored in the subscriber's database for internal consumption. Publishing/redistributing rates or historical data on a website/app requires prior written permission. This is a release blocker for a customer-facing public app until written permission is obtained.
7. IBJA does not supply city-specific rates. If the business requires true Indore dealer buy/sell prices, a separate authorized local dealer premium/quote source is required. Do not derive or invent such prices from the IBJA benchmark.

## 3. Official API details

Production base endpoints documented by IBJA:
- Non-encrypted: https://ibjarates.com/API/GoldRates/
- Encrypted: https://ibjarates.com/API/GoldRatesEncrypt/

UAT base endpoints:
- https://uat.ibjarates.com/API/GoldRates/
- https://uat.ibjarates.com/API/GoldRatesEncrypt/

Documented query parameters:
- ACCESS_TOKEN
- START_DATE
- END_DATE

The exact response schema, encryption/decryption procedure, date format, API limits, and permitted display/redistribution scope must be taken from the subscriber's current integration kit and written license. Do not guess them.

Subscription contact shown by IBJA:
- nagaraj.iyer@ibja.in
- ankitawadke@ibja.in

## 4. Proposed backend design

Cloud Functions (Node.js 20) will own all provider calls. The Android app must never contain the IBJA access token.

Secrets (names only; values must be configured securely after subscription):
- IBJA_ACCESS_TOKEN
- IBJA_API_MODE (uat / production)
- IBJA_ENCRYPTION_CONFIG (only if required by the official integration kit)

Provider adapter responsibilities:
- Call only the documented official endpoint.
- Validate HTTP status, response shape, date, session and numeric fields.
- Reject empty, malformed, future-dated, duplicate or unexpected records.
- Normalize units to INR per 10 grams for gold and INR per kilogram for silver without changing the provider's published basis.
- Preserve raw provider payload securely for diagnostics only where license permits.
- Record source, provider session, source timestamp, fetchedAt, unit, purity and tax basis.
- Never fabricate rates or silently carry an old value forward as current.

Scheduling proposal:
- Cloud Scheduler in Asia/Kolkata timezone.
- Fetch after the two official publication windows, initially around 12:40 and 18:40 IST on weekdays.
- Confirm exact timing with IBJA support/UAT before production.
- Holiday/no-record response is a normal no-update state; keep previous record visibly stale and do not overwrite it.
- Add bounded retries, timeout, structured logs and failure alerts. Avoid frequent polling because IBJA states rates are released twice daily.

Firestore collections proposal:
- publicRates/current — latest permitted-to-display benchmark values and freshness metadata.
- rateHistory/{date_session} — immutable AM/PM snapshots; deduplicate by provider date + session.
- providerRuns/{runId} — status, duration, record count, error code (no secrets).
- adminAuditLogs/{eventId} — actor UID, action, timestamp, changed fields; never log tokens.

Admin security:
- Firebase Authentication required.
- Admin authorization through server-managed custom claim (for example admin: true).
- Only trusted callable/HTTPS Cloud Functions may write rates or admin changes.
- Client must never be allowed to assign its own admin claim or write provider data directly.
- Add App Check, rate limiting and audit logging before public release.

## 5. Android implementation plan

1. Inspect and preserve existing Compose navigation and UI before editing.
2. Implement typed repository/data models for current rate, history, provider freshness and error states.
3. Subscribe to Firestore current rates; show loading, no-data, stale, holiday and provider-error states distinctly.
4. Add history chart/list using saved AM/PM snapshots.
5. Clearly label data as “IBJA India benchmark”; show date/session and “GST/making charges excluded” where confirmed by the final contract.
6. Do not label IBJA values as Indore local dealer BUY/SELL prices.
7. Add admin status screen for last successful fetch, last error, freshness and provider configuration status. Admin-only manual override must be separately labelled and audited if later approved.

## 6. Source audit prerequisites still open

The original Android source and Functions source are packaged in app.zip and functions.zip. Their archive entries have been identified, but the full MainActivity.kt and functions/index.js text has not yet been independently extracted and reviewed line by line. Complete this before modifying existing application logic.

Also inspect:
- original app/build.gradle.kts and root Gradle settings/plugins;
- AndroidManifest permissions and exported components;
- google-services.json project/package match (do not publish secrets);
- functions/package.json and exact existing exports;
- Firestore rules and Firebase project deployment state.

The current CI build uses ci/app.build.gradle.kts as an override; this is not proof that the original archived Gradle project builds independently.

## 7. Release gates

Do not mark production-ready until all are true:
- IBJA subscription and integration kit received.
- Written permission explicitly covers displaying/redistributing IBJA rates and historical rates in the intended public Android app.
- Provider contract/schema and encryption verified against UAT.
- Indore local quote requirement resolved: either clearly present IBJA as India benchmark, or separately contract a local dealer feed.
- Source audit completed and original build configuration repaired/validated.
- Backend tests cover success, holiday/no-record, malformed payload, duplicate session, stale feed, timeout and provider outage.
- Firestore rules, Auth custom claims, App Check and secret handling tested.
- Android functional tests and real-device checks passed.
- Signed release APK/AAB built and verified.

## 8. Explicit safety boundaries

- No API key, subscription or market value is invented.
- No live rates are displayed until real authorized provider data is available.
- No Firebase deployment, main-branch write, merge or release publication without explicit user approval.
