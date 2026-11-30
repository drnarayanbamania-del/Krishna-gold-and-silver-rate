const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
admin.initializeApp();
const db = admin.firestore();

// Add a licensed provider adapter here after obtaining an API subscription.
// Never put provider API keys in the Android app or a public Firestore document.
const METALS_API_KEY = defineSecret('METALS_API_KEY');

exports.publishRates = onCall({ secrets: [METALS_API_KEY] }, async (request) => {
  if (!request.auth || request.auth.token.admin !== true) {
    throw new HttpsError('permission-denied', 'Admin access required.');
  }
  // Provider-specific parsing is intentionally not fabricated.
  // Replace this block with the selected licensed feed's documented endpoint/schema.
  const key = METALS_API_KEY.value();
  if (!key) throw new HttpsError('failed-precondition', 'Configure METALS_API_KEY first.');
  throw new HttpsError('unimplemented', 'Connect a verified provider adapter before publishing rates.');
});

exports.refreshRatesSchedule = onSchedule('every 5 minutes', async () => {
  // Schedule placeholder. Implement only after provider license, endpoint and field mapping are verified.
  console.log('KRISHNA rate refresh is awaiting a configured licensed market-data adapter.');
});
