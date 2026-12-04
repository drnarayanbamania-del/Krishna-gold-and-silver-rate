# KRISHNA Gold & Silver — IBJA Integration Preparation

Native Android (Kotlin + Jetpack Compose) and Firebase starter for the KRISHNA Gold & Silver application.

## Current integration status

- Selected provider: **IBJA Gold & Silver Rates API**.
- API subscription/access: **Not yet obtained**.
- Provider credentials: **Not configured**.
- Live rates: **Not available; no market values are fabricated**.
- Automatic refresh: planned for the two IBJA publication sessions, subject to UAT confirmation.
- Public app display: blocked until IBJA gives written permission for redistribution/display, including historical data.
- Market scope: IBJA publishes an India-wide benchmark; it is not an Indore jeweller's local BUY/SELL quote.
- Main branch: unchanged. Development work is isolated to `feature/indore-auto-rates`.

## Important provider limitations

IBJA benchmark rates must be labelled as IBJA/India benchmark data. Do not present them as Indore dealer rates. Gold/silver values, units, tax basis, source date and session must be taken from the provider's actual response and current integration kit.

Do not display placeholder zeros as prices. Do not silently carry a previous rate forward as current. A holiday/no-publication day should show the last successful update as stale, with its original timestamp.

## Repository documentation

- [IBJA provider implementation plan](docs/IBJA_PROVIDER_IMPLEMENTATION_PLAN.md)
- [IBJA source audit](docs/IBJA_SOURCE_AUDIT.md)
- [Finalization and release gates](docs/IBJA_FINALIZATION_STATUS.md)

## Architecture after approval and UAT

IBJA API → Firebase Cloud Functions (server-side secret) → validated and normalized Firestore records → Android app.

The Android app must never contain the IBJA access token. Credentials belong in Firebase Secret Manager / Functions secrets. Provider writes must be server-side only. Admin privileges must use server-managed Firebase custom claims, not user-editable profile fields.

## Required before production

1. Obtain IBJA subscription quote and current API integration kit.
2. Obtain UAT credentials and verify endpoint, response schema, encryption/decryption, date/session fields, rate limits and retry policy.
3. Obtain written permission to display rates and history in the customer-facing Android app.
4. Complete full Kotlin source/UI audit and verify the original Gradle build configuration.
5. Tighten Firestore user profile rules and verify all authorization uses server-managed custom claims.
6. Implement and test provider adapter, scheduled refresh, idempotent history snapshots, stale-feed handling, alerts and admin monitoring.
7. Run UAT and real-device tests; build a signed release APK/AAB.
8. Obtain explicit approval before Firebase deployment, merge into `main`, or public release.

## Build

The current GitHub Actions workflow builds a **debug APK** using a CI Gradle override. This is not a signed production release and does not establish that the original archived Android project builds without the override. See the workflow run and build logs before relying on an artifact.

## Safety

No provider key, subscription, live rate or local dealer quote is embedded in this repository. No Firebase deployment or production publication is authorized by this preparation work.
