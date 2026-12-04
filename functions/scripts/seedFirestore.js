#!/usr/bin/env node
'use strict';

/**
 * One-off Firestore seeding for KRISHNA Gold & Silver (project krishna-golds).
 *
 * The app and the scheduled functions already read these documents; this script
 * fills them without needing the Android app or a callable invocation:
 *
 *   video   → appContent/goldVideo  { title, url, videoId, thumbnailUrl, source }
 *   rates   → publicRates/current + rateHistory/{rateDate}_{session} + adminAuditLogs
 *   status  → prints what is currently stored
 *
 * It never invents a rate: the `rates` command only accepts a JSON file the owner
 * fills, and it validates that file with the same rules as the publishRates
 * callable (real date, not future, AM/PM/FULL_DAY, 1–20 rows, positive prices,
 * allowed units, unique ids). `--dry-run` validates and prints without writing.
 *
 * Usage (from the functions/ directory, after `npm install`):
 *
 *   node scripts/seedFirestore.js status
 *   node scripts/seedFirestore.js video --url https://www.youtube.com/watch?v=ID \
 *       --title "गोल्ड प्राइस प्रेडिक्शन · 8 दिसंबर"
 *   node scripts/seedFirestore.js rates --file rates.json
 *
 * Credentials: pass the service-account JSON with --key <path>, or set
 * GOOGLE_APPLICATION_CREDENTIALS, or drop the file in the repo root as
 * serviceAccountKey.json (git-ignored). Without credentials only --dry-run works.
 */

const fs = require('fs');
const path = require('path');

const {
  validatePublishRequest,
  compareBoards,
  ValidationError,
} = require('../rateValidation');

const PROJECT_ID = 'krishna-golds';
const SOURCE = 'KRISHNA_INDORE';
const SCHEMA_VERSION = 1;
const DEFAULT_VIDEO_TITLE = 'गोल्ड प्राइस प्रेडिक्शन · एक्सपर्ट का अनुमान';

const USAGE = `KRISHNA Firestore seed

  node scripts/seedFirestore.js status [--key <service-account.json>]

  node scripts/seedFirestore.js video --url <youtube watch/short URL>
      [--title "card title"] [--thumbnail <https url>] [--source manual|auto]
      [--dry-run] [--key <service-account.json>]

  node scripts/seedFirestore.js rates --file <rates.json> [--dry-run]
      [--key <service-account.json>]

The rates file must be:
  {
    "rateDate": "YYYY-MM-DD",           // today or earlier (IST)
    "session": "AM" | "PM" | "FULL_DAY",
    "rates": [
      { "id": "gold-24k", "name": "Gold 24K", "buy": 0, "sell": 0, "unit": "₹/10g" }
    ]
  }
Prices must be real positive numbers — publish no row instead of a zero price.
Nothing is written unless --dry-run is absent.`;

function die(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function log(message) {
  console.log(message);
}

/** Minimal flag parser: `command --flag value --bool`. */
function parseArgs(argv) {
  const valueFlags = new Set(['--key', '--project', '--url', '--title', '--thumbnail', '--source', '--file']);
  const boolFlags = new Set(['--dry-run', '--help', '-h']);
  const options = { _: [] };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (boolFlags.has(token)) {
      options[token === '-h' ? '--help' : token] = true;
    } else if (valueFlags.has(token)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) die(`${token} needs a value.`);
      options[token] = value;
      i += 1;
    } else if (token.startsWith('--')) {
      die(`Unknown option ${token}. Run with --help to see the options.`);
    } else {
      options._.push(token);
    }
  }

  return options;
}

/** Video id from a youtube.com/watch, m.youtube.com, music.youtube.com or youtu.be URL. */
function youtubeVideoId(url) {
  if (typeof url !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;

  const host = parsed.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const idPattern = /^[A-Za-z0-9_-]{6,}$/;

  if (host === 'youtu.be') {
    const id = parsed.pathname.slice(1).split('/')[0];
    return idPattern.test(id) ? id : null;
  }
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    const id = parsed.searchParams.get('v');
    return id && idPattern.test(id) ? id : null;
  }
  return null;
}

/** Builds the appContent/goldVideo document, or throws with a readable reason. */
function buildVideoDoc({ url, title, thumbnail, source } = {}) {
  const cleanUrl = typeof url === 'string' ? url.trim() : '';
  if (!/^https:\/\//.test(cleanUrl)) die('--url must be an https YouTube link.');
  const videoId = youtubeVideoId(cleanUrl);
  if (!videoId) die('--url must be a YouTube watch (…?v=ID) or youtu.be/ID link.');

  const cleanThumb = typeof thumbnail === 'string' ? thumbnail.trim() : '';
  if (cleanThumb && !/^https:\/\//.test(cleanThumb)) die('--thumbnail must be an https image URL.');

  const pin = typeof source === 'string' && source.trim() ? source.trim() : 'manual';
  if (!['manual', 'auto'].includes(pin)) die('--source must be "manual" (never overwritten) or "auto".');

  const cleanTitle = (typeof title === 'string' && title.trim()) || DEFAULT_VIDEO_TITLE;
  if (cleanTitle.length > 120) die('--title must be 120 characters or fewer.');

  return {
    title: cleanTitle,
    url: cleanUrl,
    videoId,
    thumbnailUrl: cleanThumb || `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`,
    source: pin,
  };
}

/** Reads and validates the owner's rates file with the publishRates rules. */
function readRatesFile(file) {
  if (!file) die('rates needs --file <rates.json> (see --help for the shape).');
  const absolute = path.resolve(file);
  if (!fs.existsSync(absolute)) die(`rates file not found: ${absolute}`);

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  } catch (error) {
    die(`rates file is not valid JSON: ${error.message}`);
  }

  try {
    return validatePublishRequest(parsed);
  } catch (error) {
    if (error instanceof ValidationError) die(`${error.code}: ${error.message}`);
    die(String((error && error.message) || error));
  }
  return null;
}

/** Service-account path: --key, then the repo's git-ignored copy, then ADC. */
function resolveKeyPath(explicit) {
  if (explicit) {
    if (!fs.existsSync(path.resolve(explicit))) die(`--key file not found: ${path.resolve(explicit)}`);
    return path.resolve(explicit);
  }
  const candidates = [
    path.resolve(__dirname, '../../serviceAccountKey.json'),
    path.resolve(__dirname, '../serviceAccountKey.json'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function connect({ key, project }) {
  let admin;
  try {
    admin = require('firebase-admin');
  } catch {
    die('firebase-admin is not installed. Run `npm install` inside functions/ first.');
  }

  const projectId = project || PROJECT_ID;
  const keyPath = resolveKeyPath(key);
  const options = { projectId };

  if (keyPath) {
    options.credential = admin.credential.cert(JSON.parse(fs.readFileSync(keyPath, 'utf8')));
    log(`• credentials: ${keyPath}`);
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    log('• credentials: GOOGLE_APPLICATION_CREDENTIALS');
  } else {
    die(
      'No service-account credentials. Pass --key <service-account.json>, or set\n' +
        '  GOOGLE_APPLICATION_CREDENTIALS, or place serviceAccountKey.json in the repo\n' +
        '  root (git-ignored). Firebase console → Project settings → Service accounts →\n' +
        '  Generate new private key.',
    );
  }

  admin.initializeApp(options);
  log(`• project: ${projectId}`);
  return { admin, db: admin.firestore(), projectId };
}

async function seedVideo(options) {
  const doc = buildVideoDoc({
    url: options['--url'],
    title: options['--title'],
    thumbnail: options['--thumbnail'],
    source: options['--source'],
  });

  log('\nappContent/goldVideo');
  log(JSON.stringify({ ...doc, updatedAt: '<server timestamp>' }, null, 2));

  if (options['--dry-run']) {
    log('\n(dry run — nothing written)');
    return;
  }

  const { admin, db } = connect(options);
  await db.collection('appContent').doc('goldVideo').set(
    { ...doc, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
    { merge: true },
  );
  log(`\n✔ written. source: "${doc.source}"${doc.source === 'manual' ? ' — refreshGoldVideo will not overwrite it.' : ' — the daily refresh may replace it.'}`);
  log('  The app picks this up through its snapshot listener; no APK rebuild needed.');
}

async function seedRates(options) {
  const payload = readRatesFile(options['--file']);
  const { rateDate, session, rates, docId } = payload;

  log(`\npublicRates/current  ←  ${rateDate} ${session} (${rates.length} row(s), ${docId})`);
  log(JSON.stringify({ rateDate, session, rates }, null, 2));

  if (options['--dry-run']) {
    log('\n(dry run — nothing written)');
    return;
  }

  const { admin, db, projectId } = connect(options);
  const publishedAt = admin.firestore.Timestamp.now();
  const record = {
    rateDate,
    session,
    rates,
    source: SOURCE,
    schemaVersion: SCHEMA_VERSION,
    updatedAt: publishedAt,
    enteredBy: 'seedFirestore.js',
  };

  const historyRef = db.collection('rateHistory').doc(docId);
  const currentRef = db.collection('publicRates').doc('current');
  const auditRef = db.collection('adminAuditLogs').doc();

  try {
    await db.runTransaction(async (transaction) => {
      const [historySnapshot, currentSnapshot] = await Promise.all([
        transaction.get(historyRef),
        transaction.get(currentRef),
      ]);

      if (historySnapshot.exists) {
        throw new Error(`A ${session} board for ${rateDate} already exists as ${docId}.`);
      }
      if (currentSnapshot.exists && compareBoards({ rateDate, session }, currentSnapshot.data()) < 0) {
        const current = currentSnapshot.data() || {};
        throw new Error(
          `The current board is ${current.rateDate} ${current.session}, which is newer than ${rateDate} ${session}.`,
        );
      }

      transaction.set(historyRef, record);
      transaction.set(currentRef, record);
      transaction.set(auditRef, {
        action: 'seedRates',
        actorUid: 'seedFirestore.js',
        rateDate,
        session,
        docId,
        rateCount: rates.length,
        productIds: rates.map((rate) => rate.id),
        createdAt: publishedAt,
      });
    });
  } catch (error) {
    die(String((error && error.message) || error));
  }

  log(`\n✔ published ${rateDate} ${session} → publicRates/current, rateHistory/${docId} (project ${projectId}).`);
  log('  Rate rows: ' + rates.map((rate) => `${rate.id}=₹${rate.buy}/${rate.sell}`).join(', '));
}

async function showStatus(options) {
  const { db, projectId } = connect(options);
  const [current, history, video] = await Promise.all([
    db.collection('publicRates').doc('current').get(),
    db.collection('rateHistory').orderBy('updatedAt', 'desc').limit(5).get(),
    db.collection('appContent').doc('goldVideo').get(),
  ]);

  log(`\nproject ${projectId}`);

  log('\npublicRates/current:');
  if (!current.exists) {
    log('  (missing — no rate published yet; the app shows its demo values)');
  } else {
    const data = current.data() || {};
    const updated = data.updatedAt && data.updatedAt.toDate ? data.updatedAt.toDate().toISOString() : 'unknown';
    log(`  ${data.rateDate || '?'} ${data.session || '?'} · ${(data.rates || []).length} row(s) · updatedAt ${updated}`);
  }

  log('\nrateHistory (latest 5):');
  if (history.empty) log('  (empty)');
  history.forEach((doc) => {
    const data = doc.data() || {};
    log(`  ${doc.id} · ${(data.rates || []).length} row(s)`);
  });

  log('\nappContent/goldVideo:');
  if (!video.exists) {
    log('  (missing — the app opens its built-in default video)');
  } else {
    const data = video.data() || {};
    log(`  ${data.title || '(no title)'}`);
    log(`  ${data.url || '(no url)'} · source: ${data.source || 'manual (absent)'}`);
    log(`  thumbnail: ${data.thumbnailUrl || '(derived by the app from the url)'}`);
  }
  log('');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const command = options._[0];

  if (options['--help'] || command === 'help' || !command) {
    log(USAGE);
    return;
  }

  if (command === 'video') return seedVideo(options);
  if (command === 'rates') return seedRates(options);
  if (command === 'status') return showStatus(options);

  die(`Unknown command "${command}". Run with --help.`);
}

if (require.main === module) {
  main().catch((error) => die(String((error && error.stack) || error)));
}

module.exports = { parseArgs, youtubeVideoId, buildVideoDoc, readRatesFile };
