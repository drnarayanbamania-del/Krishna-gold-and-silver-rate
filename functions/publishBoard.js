'use strict';

/**
 * The one writer for a rate board.
 *
 * `publicRates/current`, the immutable `rateHistory/{rateDate}_{session}`
 * snapshot and an `adminAuditLogs` entry are written in a single transaction, so
 * the app can never read a current board without its history entry. The callable
 * (`index.js`), the seeding script (`scripts/seedFirestore.js`) and the scheduled
 * IBJA job (`jobs.runRatesPublish`) all publish through this function, which
 * keeps the rules identical: an existing date+session is never overwritten and an
 * older board never replaces a newer one.
 */

const { compareBoards, validatePublishRequest } = require('./rateValidation');

const SOURCE = 'KRISHNA_INDORE';
const SCHEMA_VERSION = 1;

/**
 * @param {object} options
 * @param {object} options.db            Firestore instance
 * @param {object} options.admin         firebase-admin (Timestamp only)
 * @param {object} options.payload       { rateDate, session, rates } — validated here too
 * @param {string} options.enteredBy     who published it (uid, script name, "ibja-auto")
 * @param {string} [options.source]      board source label, default KRISHNA_INDORE
 * @param {string} [options.action]      audit action name
 * @param {object} [options.meta]        extra non-schema fields kept on the record (e.g. basis)
 */
async function publishBoard({ db, admin, payload, enteredBy, source = SOURCE, action = 'publishRates', meta = {} }) {
  const { rateDate, session, rates, docId } = validatePublishRequest(payload);
  const publishedAt = admin.firestore.Timestamp.now();

  const record = {
    rateDate,
    session,
    rates,
    source,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: publishedAt,
    enteredBy,
    ...meta,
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
      throw new Error(`A ${session} board for ${rateDate} is already published as ${docId}.`);
    }

    if (currentSnapshot.exists && compareBoards({ rateDate, session }, currentSnapshot.data()) < 0) {
      const current = currentSnapshot.data() || {};
      throw new Error(
        `Cannot publish ${rateDate} ${session}: the current board is ${current.rateDate} ${current.session}, which is newer.`,
      );
    }

    transaction.set(historyRef, record);
    transaction.set(currentRef, record);
    transaction.set(auditRef, {
      action,
      actorUid: enteredBy,
      rateDate,
      session,
      docId,
      rateCount: rates.length,
      productIds: rates.map((rate) => rate.id),
      createdAt: publishedAt,
      ...(meta.basis ? { basis: meta.basis } : {}),
    });
  });

  return { docId, rateDate, session, rateCount: rates.length, publishedAt };
}

module.exports = { publishBoard, SOURCE, SCHEMA_VERSION };
