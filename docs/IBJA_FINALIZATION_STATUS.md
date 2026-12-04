# IBJA Integration Finalization Status

> **Superseded (2026-12-04):** the product requirement changed to Indore local market rates. IBJA is no longer the selected direction — see [Indore rates plan](INDORE_RATES_PLAN.md). The IBJA blockers listed below no longer gate this product; the Android audit findings still stand.

Date: 2026-12-04
Status: Development preparation finalized; production integration blocked by external prerequisites.

## Decision record

- Provider: IBJA official Gold & Silver Rates API.
- API access: Not yet subscribed; no UAT or production credentials.
- Refresh: automatic, aligned to two IBJA daily sessions, after UAT timing confirmation.
- Product presentation: India-wide IBJA benchmark, not Indore dealer BUY/SELL.
- Target branch: `feature/indore-auto-rates`.
- Main branch: must remain untouched until explicit approval.

## Completed in this preparation phase

- Created `feature/indore-auto-rates` from `fix/jvm-target-17`.
- Added `docs/IBJA_PROVIDER_IMPLEMENTATION_PLAN.md`.
- Added `docs/IBJA_SOURCE_AUDIT.md`.
- Updated README to reflect IBJA selection and access-pending status.
- Changed Android CI push trigger to the feature branch only; it no longer runs from pushes to main or fix/jvm-target-17.
- Verified the GitHub branch refs; main SHA at verification: `4c609b9429d3f2156388741ba98e1050f681256c`.

## Audit results

### Backend

The readable root `index.js` contains:
- An admin callable guarded by Firebase custom claim `admin === true`.
- A generic secret placeholder `METALS_API_KEY`.
- An intentional `unimplemented` error instead of a provider adapter.
- A schedule placeholder configured every five minutes that only logs a message.

No IBJA request, parsing, validation, Firestore publishing, history snapshots, retry policy or alerts exist yet.

### Firestore

- `publicRates` and `rateHistory` allow public reads and deny client writes. Public reads must not expose IBJA-derived data until redistribution permission is documented.
- `users/{uid}` currently permits users to update their entire own document. Restrict this to an explicit field allowlist after reviewing the app's profile fields. Authorization must rely on server-managed custom claims, not user-editable profile data.

### Android

The source archive is present, but the Kotlin source and manifest have not been fully reviewed line by line. The workflow uses a CI Gradle override and produces a debug APK only. It is not a signed release build. Full UI/navigation audit and original Gradle validation remain open.

## Hard blockers — do not bypass

1. IBJA subscription quote and contract.
2. Current IBJA API integration kit and UAT credentials.
3. Written permission for customer-facing Android display and historical rate redistribution.
4. Full Kotlin source and Android manifest audit.
5. Verified IBJA response schema, encryption/decryption, field mapping, rate limits and session semantics.

## Next implementation steps once blockers are resolved

1. Implement an IBJA-only Cloud Functions adapter with server-side secrets.
2. Use Asia/Kolkata session-aware scheduling; do not poll every five minutes.
3. Validate provider date/session, purity, numeric fields, units, source timestamps and tax basis.
4. Make history writes idempotent by provider date + session.
5. Preserve stale status on holidays/no-record/error; never relabel old data as current.
6. Add provider run logs, bounded retries and failure alerts without logging secrets.
7. Add tests for valid sessions, no-record, malformed payload, duplicate session, stale/future timestamp, rate limits, timeout and provider outage.
8. Complete secure admin monitoring and Android current/history UI only after the full Kotlin audit.
9. Test UAT and a signed release build.

## Not performed

- No credentials or market rates invented.
- No API calls made to IBJA.
- No Firebase deployment.
- No public rate publication.
- No merge or write to main.
- No signed production release.

## Release decision

**NOT PRODUCTION READY.** The preparation and audit documentation are committed to the feature branch. Production integration must wait for IBJA access, written display permission and completion of the Android source audit.
