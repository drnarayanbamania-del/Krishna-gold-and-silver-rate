# KRISHNA Source Audit — IBJA Integration Readiness

> **Superseded (2026-12-04):** the product requirement changed to Indore local market rates. IBJA is no longer the selected direction — see [Indore rates plan](INDORE_RATES_PLAN.md). This document is kept as historical record; its code findings remain accurate but most are no longer release blockers.

Audit date: 2026-12-04
Audited ref: fix/jvm-target-17
Report branch: feature/indore-auto-rates
Scope: repository tree, README, root Firebase Functions source, package manifests, Gradle configuration, Firebase configuration, Firestore rules and Android build workflow.

## Executive result

The repository has a usable Firebase/Android starter structure, but it is not ready for a real IBJA feed or public production release. The backend currently contains placeholders, the scheduled function is configured every five minutes despite IBJA publishing two sessions per day, Firestore rate collections are publicly readable, and the current rules permit users to update arbitrary fields in their own profile documents. The Android Kotlin UI source is still packaged in ZIP archives and was not line-by-line audited in this pass.

No credentials, rates, subscriptions, Firebase deployment, or main-branch changes were made.

## Findings

### Critical — public redistribution permission is not established

IBJA's FAQ says subscriber data may be stored for internal consumption, but publishing rates or historical data on a website/app requires prior written consent. The current Firestore rules allow public reads of both `publicRates` and `rateHistory`. Do not put IBJA-derived data into these public collections or expose it through the app until the written license explicitly authorizes the intended public app display and historical data publication.

Source: https://www.indiagoldratesapi.com/Faqs.aspx

### High — no functioning provider adapter

The root `index.js` defines `publishRates`, checks the Firebase custom claim `admin === true`, reads the generic `METALS_API_KEY` secret, then deliberately throws `unimplemented`. The scheduled `refreshRatesSchedule` only logs a placeholder message. There is no IBJA request, parser, validation, normalization, Firestore write, history snapshot, or provider error handling.

### High — schedule is inappropriate for IBJA

The schedule currently runs every five minutes. IBJA's published FAQ says its rates are released twice daily (12:30 and 18:30 IST), and frequent polling is unnecessary. Replace the placeholder only after UAT confirms exact availability timing. Use Asia/Kolkata-aware schedules shortly after the two release windows, with bounded retries and no overwrite when the provider returns no record.

Source: https://www.indiagoldratesapi.com/Faqs.aspx

### High — city-specific rates are not supplied

IBJA states that it provides an India-wide benchmark and does not provide state-wise or city-wise rates. Do not label the IBJA benchmark as an Indore dealer BUY/SELL quote. If the product needs actual Indore retail buy/sell prices, a separately authorized dealer pricing feed or clearly disclosed admin-maintained local price layer is needed.

Source: https://www.indiagoldratesapi.com/Faqs.aspx

### High — profile self-update rule is broad

The `/users/{uid}` rule allows an authenticated user to create and update their own entire document. This does not itself grant Firebase custom claims, but it allows arbitrary profile fields to be written. If any client code treats a profile field such as `role` or `admin` as authorization, this can become a privilege-escalation flaw. Restrict writable fields to an explicit allowlist and enforce privileged authorization exclusively with server-managed custom claims.

### Medium — public reads need a license-aware data model

The current `publicRates` and `rateHistory` rules are public-read / client-write-denied. This is appropriate only if public display rights are granted. Until then, use a private collection with authenticated, authorized access, or keep the provider data out of Firestore.

### Medium — schedule and callable names are generic

Rename/configure secrets and exports for IBJA only after receiving the official subscriber kit. Never expose access tokens in Android, source control, public Firestore, logs, or callable responses. The official API docs show token and date query parameters, dd/MM/yyyy date format, 30-day query range, and a 40-hit production limit; UAT has a 100-hit limit and serves a test date four days behind current date. Confirm these details with the current integration kit before coding.

Source: https://www.indiagoldratesapi.com/Documentation.aspx

### Medium — Android source audit remains incomplete

The repository tree shows `app.zip` and `KRISHNA-Gold-Silver-Android-Firebase-Configured.zip`; the Kotlin application source and manifest are inside archives. The archive central directory indicates compressed entries, and the current GitHub file connector returns base64 bytes but not an extracted file tree. This pass therefore does not claim a full Kotlin source/UI/navigation audit. Do not alter MainActivity or existing UI until that source is extracted and reviewed.

### Medium — CI build is a debug build with a Gradle override

The workflow extracts `app.zip` and `functions.zip`, overwrites `app/build.gradle.kts` with `ci/app.build.gradle.kts`, and runs `:app:assembleDebug`. A successful run proves only that this CI override can produce a debug APK. It does not prove the original archived Gradle configuration works, nor does it validate the Firebase deployment or production release signing.

The workflow currently triggers on pushes to `main` and `fix/jvm-target-17`. Avoid pushing changes to those branches for this feature; use the feature branch and later update workflow triggers intentionally after review.

## IBJA integration contract notes (must be rechecked against subscriber kit)

- Official production endpoints documented:
  - https://ibjarates.com/API/GoldRates/
  - https://ibjarates.com/API/GoldRatesEncrypt/
- UAT endpoints documented:
  - https://uat.ibjarates.com/API/GoldRates/
  - https://uat.ibjarates.com/API/GoldRatesEncrypt/
- Parameters: ACCESS_TOKEN, START_DATE, END_DATE.
- Documented date format: dd/MM/yyyy.
- Documented query window: up to 30 days.
- Documented production hit limit: 40; UAT hit limit: 100.
- UAT returns test data for a date four days before the current date.
- Documented payload example includes RateDate, RateTime, Purity, GoldRate and SilverRate.
- These details are not sufficient to safely implement the adapter without the official current integration kit, including any encrypted-response algorithm and field semantics.

Source: https://www.indiagoldratesapi.com/Documentation.aspx

## Recommended remediation sequence

1. Obtain IBJA subscription quote, UAT kit, schema, encryption instructions and written permission for public app + history display.
2. Extract and audit the full Kotlin source, manifest, Firebase config, and original Gradle project.
3. Tighten Firestore rules: explicit user profile field allowlist; keep provider rates private until redistribution permission is confirmed.
4. Implement an IBJA adapter in Cloud Functions only, using Secret Manager and official documented schema.
5. Implement Asia/Kolkata two-session scheduling, validation, idempotent history writes, freshness/stale states, no-record holiday handling, bounded retries and alerts.
6. Add tests for valid AM/PM records, no-record response, malformed fields, duplicate session, out-of-date/future timestamp, hit-limit response, timeout and provider outage.
7. Implement app display and history only after the Kotlin audit and license decision.
8. Validate security rules, custom claims, App Check, UAT integration and signed release build.
9. Request explicit approval before Firebase deployment, merge, or release publication.

## Branch safety

This report is committed only to `feature/indore-auto-rates`. `main` was not modified. No Firebase deployment or release was performed.
