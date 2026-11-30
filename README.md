# KRISHNA Gold & Silver — Android + Firebase starter

A native Android (Kotlin + Jetpack Compose) app foundation with a royal navy/gold theme, live Firestore listener, gold purity calculator, rate/history/settings screens, Firestore rules and a Cloud Functions integration boundary.

## Important status
- This is a source project, **not a compiled APK**.
- The current UI intentionally shows blank rates / demo mode until a verified provider publishes data.
- IBJA benchmark, MCX futures and COMEX quotes are separate feeds/products. A single API may not legally provide all of them.
- Dealer BUY/SELL prices require a dealer feed or authorized admin pricing rules.
- Do not treat demo/empty values as live market prices.

## Requirements
- Android Studio (current stable), JDK 17 or 21, Android SDK Platform 35
- Firebase project with Android app package `com.krishna.bullion`
- Firebase CLI and Node.js 20 for Cloud Functions deployment

## Firebase setup
1. Create a Firebase project and register Android app ID `com.krishna.bullion`.
2. Download `google-services.json` and place it in `app/google-services.json` (not included in this archive).
3. Enable Cloud Firestore and Authentication (enable the sign-in methods you plan to use).
4. Deploy Firestore rules: `firebase deploy --only firestore:rules`.
5. Install Functions dependencies from `functions/` and deploy after configuring the provider adapter.
6. Assign the `admin: true` custom claim to the authorized admin UID using a trusted Admin SDK environment. Never let the app assign its own admin claim.
7. Store provider credentials with `firebase functions:secrets:set METALS_API_KEY`.

## Firestore contract
Document: `publicRates/current`

```json
{
  "updatedAt": "Firestore Timestamp",
  "provider": "licensed-provider-name",
  "rates": [
    {"id":"gold999","name":"GOLD 999","buy":0,"sell":0,"unit":"INR/10g"},
    {"id":"gold22","name":"22KT GOLD","buy":0,"sell":0,"unit":"INR/10g"},
    {"id":"silver999","name":"SILVER 999","buy":0,"sell":0,"unit":"INR/kg"}
  ]
}
```

Use numeric values only after provider normalization and document the quote basis (per gram/10g/kg, GST, premium, location, timestamp and currency). Add MCX/COMEX in separate collections with contract/expiry and exchange timestamp fields; do not mix them with retail bullion rates.

## Build APK
1. Open this folder in Android Studio.
2. Add `app/google-services.json`.
3. Sync Gradle.
4. Build > Build Bundle(s) / APK(s) > Build APK(s).
5. Debug APK output: `app/build/outputs/apk/debug/app-debug.apk`.

## Remaining production work
- Select and contract a licensed market-data provider for IBJA/retail, MCX and COMEX data.
- Implement and test provider adapters in Cloud Functions; validate timestamps, units, stale-feed alerts and failure handling.
- Add secure admin sign-in, custom-claim provisioning, admin pricing editor and audit log.
- Add actual historical snapshots and charts.
- Verify market-data redistribution rights before showing rates to customers.
