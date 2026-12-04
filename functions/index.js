'use strict';

/**
 * Cloud Functions entry point.
 *
 * These schedules need the Blaze plan. The job bodies themselves live in
 * `jobs.js` so the free Spark plan can run exactly the same code from GitHub
 * Actions (`scripts/runJob.js` + `.github/workflows/scheduled-jobs.yml`).
 */

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');
const {
  ValidationError,
  compareBoards,
  validatePublishRequest,
} = require('./rateValidation');
const { runVideoRefresh, runForecastJob, runFreshnessMonitor } = require('./jobs');

admin.initializeApp();
const db = admin.firestore();

const SOURCE = 'KRISHNA_INDORE';
const SCHEMA_VERSION = 1;

/**
 * Publishes the KRISHNA Indore rate board.
 *
 * Admin only: the caller must hold the server-managed custom claim `admin === true`.
 * Writes `publicRates/current` (the board the app displays) and an immutable
 * `rateHistory/{rateDate}_{session}` snapshot, plus an audit record. All three
 * happen in one transaction, so the app can never read a current board that has
 * no matching history entry.
 *
 * On the free plan this callable is not deployed; use
 * `npm run seed:rates -- --file <board.json>` instead, which validates the same
 * way and writes the same three documents.
 */
exports.publishRates = onCall(async (request) => {
  if (!request.auth || request.auth.token.admin !== true) {
    throw new HttpsError('permission-denied', 'Admin access required.');
  }

  let payload;
  try {
    payload = validatePublishRequest(request.data);
  } catch (error) {
    if (error instanceof ValidationError) throw new HttpsError(error.code, error.message);
    throw error;
  }

  const { rateDate, session, rates, docId } = payload;
  const publishedAt = admin.firestore.Timestamp.now();

  const record = {
    rateDate,
    session,
    rates,
    source: SOURCE,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: publishedAt,
    enteredBy: request.auth.uid,
  };

  const historyRef = db.collection('rateHistory').doc(docId);
  const currentRef = db.collection('publicRates').doc('current');
  const auditRef = db.collection('adminAuditLogs').doc();

  await db.runTransaction(async (transaction) => {
    const [historySnapshot, currentSnapshot] = await Promise.all([
      transaction.get(historyRef),
      transaction.get(currentRef),
    ]);

    if (historySnapshot.exists) {
      throw new HttpsError(
        'already-exists',
        `A ${session} board for ${rateDate} is already published as ${docId}.`,
      );
    }

    if (currentSnapshot.exists && compareBoards({ rateDate, session }, currentSnapshot.data()) < 0) {
      const current = currentSnapshot.data() || {};
      throw new HttpsError(
        'failed-precondition',
        `Cannot publish ${rateDate} ${session}: the current board is ${current.rateDate} ${current.session}, which is newer.`,
      );
    }

    transaction.set(historyRef, record);
    transaction.set(currentRef, record);
    transaction.set(auditRef, {
      action: 'publishRates',
      actorUid: request.auth.uid,
      rateDate,
      session,
      docId,
      rateCount: rates.length,
      productIds: rates.map((rate) => rate.id),
      createdAt: publishedAt,
    });
  });

  return {
    ok: true,
    docId,
    rateDate,
    session,
    rateCount: rates.length,
    publishedAt: publishedAt.toDate().toISOString(),
  };
});

/** Daily 07:00 IST trending video refresh — see `jobs.runVideoRefresh`. */
exports.refreshGoldVideo = onSchedule(
  { schedule: 'every day 07:00', timeZone: 'Asia/Kolkata', retryCount: 1 },
  () => runVideoRefresh({ db, admin }),
);

/** 3–7 day outlook rebuild every 6 hours — see `jobs.runForecastJob`. */
exports.rateForecastJob = onSchedule(
  { schedule: 'every 6 hours', timeZone: 'Asia/Kolkata', retryCount: 0 },
  () => runForecastJob({ db, admin }),
);

/** Read-only freshness monitor — see `jobs.runFreshnessMonitor`. */
exports.rateFreshnessMonitor = onSchedule(
  { schedule: 'every 30 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 },
  () => runFreshnessMonitor({ db, admin }),
);
