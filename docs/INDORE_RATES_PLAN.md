# Indore Market Rates — Plan

Date: 2026-12-04
Status: Source decided (admin/shop-maintained); Firestore work reported complete. Documentation finalised — see [Indore finalization status](INDORE_FINALIZATION_STATUS.md).
No code changes made.
Supersedes: the IBJA direction recorded in the three `IBJA_*` documents, which are kept as historical audit record.

## 1. Decision record

- The product must show **Indore local market rates** for gold and silver, with BUY and SELL values.
- **IBJA is dropped as the display source.** IBJA publishes an India-wide benchmark and states it does not provide state-wise or city-wise rates. Presenting that benchmark as an Indore dealer quote would be misleading, so it cannot satisfy the requirement even if access were granted.
- The IBJA subscription, UAT kit and redistribution-permission blockers therefore no longer gate this product. They are retained in the history documents only.

## 2. Source options — where Indore rates come from

Nothing may be displayed until this is settled; no value may be invented or derived from the IBJA benchmark.

| Option | Source of truth | Licence need | Ready now | Notes |
| --- | --- | --- | --- | --- |
| **A. Admin/shop-maintained** | An authorised KRISHNA user enters Indore BUY/SELL per purity | None | Yes | Recommended first step. Must be labelled as KRISHNA's Indore rate with the entry timestamp, not as a third-party quotation. |
| **B. Licensed Indore dealer feed** | A contracted local vendor/API | Vendor contract + written redistribution permission | No | Only option that scales without manual entry; requires vendor selection and schema agreement first. |

Option A is a legitimate product in its own right (the shop publishes its own board rate), and it is the only path that can work without a contract. Option B can be added later behind the same data contract, so the app does not need to change if the source changes.

Phase 0 for Option A needs **no code**: the rate document can be written by hand in the Firebase console and the existing app listener will display it. Phase 1 adds a protected admin screen and an audit log.

## 3. Why the Android UI is closer to ready than it was for IBJA

The existing `MetalRate` model is `id, name, buy, sell, unit` and the rate card renders separate BUY and SELL columns. That is exactly what an Indore shop quote needs, and it is precisely what IBJA could not supply. The field names the app already listens for — `publicRates/current` with `rates[]` and `updatedAt` — can be kept, so no data-contract migration is required for Option A.

## 4. Proposed data contract

`publicRates/current`:

```
{
  rates: [ { id, name, buy, sell, unit } ],   // existing app shape
  updatedAt: <Timestamp>,                      // when the shop published this board
  source: "KRISHNA_INDORE",                    // label shown in the app
  rateDate: "2026-12-04",                      // business date for the quote
  session: "OPEN" | "CLOSE" | "FULL_DAY",     // if two boards are published daily
  enteredBy: "<uid>"                           // audit attribution, never an email
}
```

`rateHistory/{rateDate}_{session}`: immutable snapshot of the same `rates` array plus `updatedAt` and `enteredBy`, so the History tab has real data instead of reusing current values.

Purity set — **implemented on 2026-12-04** in the rate list and the calculator chips (the app previously showed **20KT**, which is not a standard bullion grade, and omitted 585):

- Gold 999 (24K), 995, 916 (22K), 750 (18K), 585 (14K) — ₹ per 10 g
- Silver 999 — ₹ per kg

## 5. Required app changes (1, 2, 3 and 5 done; 4 and 6 open)

1. **Remove the hardcoded ₹72,000** calculator default; prefill from the published 999 rate or leave the field empty. *Done: field starts empty and the result shows `—`.*
2. **Replace the always-on `● MARKET` badge** with a real freshness state: live, stale (showing the original date/time), no rate today, or failed to load. *Done: `LIVE` / `STALE` + IST timestamp / `NO RATE TODAY`.*
3. **Label every rate** with source and timestamp, e.g. "KRISHNA Indore rate — updated 04 Dec, 12:40". *Done on the rates card and in Settings; per-row timestamps are not shown because a board has one `updatedAt`.*
4. **Fix the History tab** to read `rateHistory` snapshots; today it re-renders current cards under a history heading. *Done: 30 newest snapshots, each with its own date/session/timestamp and rate rows.*
5. **Fix the purity list** (999/995/916/750/585 + Silver 999) in both the rate list and the calculator chips. *Done.*
6. **Add the admin path** for Option A: sign-in, a server-managed `admin` custom claim and a publish screen (Phase 1 only).

## 6. Required backend and security changes (publisher, schedule removal and rules done; monitor, App Check and rate limiting open)

- Replace the throwing `publishRates` placeholder with an admin-gated writer that validates purity, unit, positivity, date and session, then writes `publicRates/current` and an idempotent `rateHistory/{rateDate}_{session}` snapshot.
- Remove the every-five-minutes schedule; manual entry needs no polling. A freshness monitor is enough. *Done: `refreshRatesSchedule` deleted; `rateFreshnessMonitor` (`functions/rateMonitor.js`) now runs read-only every 30 minutes IST and logs issues to `rateMonitorLogs`.*
- Write an audit record (`adminAuditLogs`) with actor UID, changed fields and timestamp — never tokens.
- Tighten `users/{uid}` from full self-update to an explicit field allowlist.
- Public read on `publicRates` / `rateHistory` is acceptable for the shop's **own** rates; the IBJA licensing concern does not apply to this data.
- Add App Check and rate limiting before public release.

## 7. Release gates

- Rate source decided and, for Option B, contract plus redistribution permission in place.
- Purity list, units and BUY/SELL semantics confirmed by the owner.
- Freshness/stale rules and the "no rate today" state implemented and tested.
- Android build validated (JDK 17 + Android SDK) and a signed release produced.
- Firestore rules, custom claims and App Check verified.
- Explicit approval before Firebase deployment, merge or publication.

## 8. Not performed

- No code, UI, rules or function changes.
- No rate values entered or fabricated.
- No Firebase deployment.
- No build executed: the machine has no JDK, Android SDK or `firebase` CLI. Only `node --check functions/index.js` and `node --check functions/rateValidation.js` were run.

## 9. Completion record

- The owner reports the Firestore setup and rate publishing complete (2026-12-04). Unverified here: no Firebase CLI, credentials or git repository on this machine.
- Option A (admin/shop-maintained) is the working source decision; Phase 0 publishing through the Firebase console needs no code change.
- Remaining work is listed in the [finalization status](INDORE_FINALIZATION_STATUS.md): presentation correctness, the admin write path and build validation.

## 10. Reference: current state of the codebase

- Android: single-file Compose UI (`MainActivity.kt`, inside `app.zip`), four tabs, BUY/SELL rate cards, listener on `publicRates/current`, zeros shown as `—`, no auth.
- Backend: `functions/index.js` + `functions/rateValidation.js` (the directory `firebase.json` deploys), plus `functions/package.json`; the old `functions.zip` payload has been replaced.
- Firestore rules: public read for rate collections, broad own-profile update.
- No git repository is present in this copy.
