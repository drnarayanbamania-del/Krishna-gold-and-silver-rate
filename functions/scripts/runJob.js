#!/usr/bin/env node
'use strict';

/**
 * Runs one of the scheduled jobs from a plain Node process.
 *
 * This is the free-plan runner: the Spark plan cannot deploy Cloud Functions,
 * so GitHub Actions calls this script on a schedule
 * (.github/workflows/scheduled-jobs.yml) and it writes with a service account.
 * The job bodies are the same `jobs.js` functions the Cloud Functions schedules
 * wrap, so both runners behave identically.
 *
 * Usage (from the functions/ directory, after `npm install`):
 *
 *   node scripts/runJob.js video       # daily trending video → appContent/goldVideo
 *   node scripts/runJob.js forecast    # 3–7 day outlook   → rateForecasts/latest
 *   node scripts/runJob.js monitor     # freshness check    → rateMonitorLogs
 *   node scripts/runJob.js rates       # IBJA board        → publicRates/current (needs METALS_DEV_API_KEY)
 *   node scripts/runJob.js all         # video, forecast and monitor, in that order
 *
 * `rates --dry-run` fetches the IBJA feed, prints the board it would publish and
 * writes nothing — no Firestore credentials needed for that mode.
 *
 * After each job it merges the outcome into `systemJobs/latest.<job>`:
 * { status: ok|skipped|failed, ranAt, finishedAt, durationMs, result, error,
 *   target: github-actions|cli }. Inspect that document to confirm the cron ran.
 *
 * Credentials: `--key <service-account.json>`, or the file's JSON in
 * FIREBASE_SERVICE_ACCOUNT (how GitHub Actions passes it), or
 * GOOGLE_APPLICATION_CREDENTIALS, or serviceAccountKey.json in the repo root
 * (git-ignored). Settings (YOUTUBE_API_KEY, YOUTUBE_MIN_VIEWS,
 * YOUTUBE_ALLOWED_CHANNELS, ALERT_WEBHOOK_URL, AI_*) come from the environment.
 */

const fs = require('fs');
const path = require('path');

const {
  runVideoRefresh,
  runForecastJob,
  runFreshnessMonitor,
  runRatesPublish,
  runJobWithStatus,
} = require('../jobs');

const PROJECT_ID = 'krishna-golds';
const JOBS = ['video', 'forecast', 'monitor', 'rates'];
/** `all` keeps its original meaning: the three jobs that need no market key. */
const ALL_JOBS = ['video', 'forecast', 'monitor'];

const USAGE = `KRISHNA scheduled jobs (free plan runner)

  node scripts/runJob.js <video|forecast|monitor|rates|all> [--key <service-account.json>]
      [--project <projectId>] [--dry-run]

video      daily trending video  → appContent/goldVideo   (needs YOUTUBE_API_KEY)
forecast   3–7 day outlook       → rateForecasts/latest
monitor    freshness check       → rateMonitorLogs        (alerts need ALERT_WEBHOOK_URL)
rates      IBJA board            → publicRates/current     (needs METALS_DEV_API_KEY)
all        runs video, forecast and monitor

--dry-run  rates only: fetches and prints the board, writes nothing and needs no
           Firestore credentials.

Every job is safe to re-run. Credentials: --key, FIREBASE_SERVICE_ACCOUNT,
GOOGLE_APPLICATION_CREDENTIALS, or serviceAccountKey.json in the repo root.`;

function die(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const valueFlags = new Set(['--key', '--project']);
  const boolFlags = new Set(['--dry-run']);
  const options = { _: [] };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      options.help = true;
    } else if (boolFlags.has(token)) {
      options[token] = true;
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
  const inline = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();

  let credential;
  if (keyPath) {
    credential = admin.credential.cert(JSON.parse(fs.readFileSync(keyPath, 'utf8')));
    console.log(`• credentials: ${keyPath}`);
  } else if (inline.startsWith('{')) {
    credential = admin.credential.cert(JSON.parse(inline));
    console.log('• credentials: FIREBASE_SERVICE_ACCOUNT');
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    credential = admin.credential.applicationDefault();
    console.log('• credentials: GOOGLE_APPLICATION_CREDENTIALS');
  } else {
    die(
      'No service-account credentials. Pass --key <service-account.json>, or set\n' +
        '  FIREBASE_SERVICE_ACCOUNT (the JSON itself), or GOOGLE_APPLICATION_CREDENTIALS,\n' +
        '  or place serviceAccountKey.json in the repo root (git-ignored).\n' +
        '  Firebase console → Project settings → Service accounts → Generate new private key.',
    );
  }

  admin.initializeApp({ projectId, credential });
  console.log(`• project: ${projectId}`);
  return { admin, db: admin.firestore() };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const requested = options._[0] || 'all';
  if (requested !== 'all' && !JOBS.includes(requested)) {
    die(`Unknown job "${requested}". Run with --help to see the options.`);
  }

  // --dry-run is deliberately limited to `rates`: it is the only job that talks
  // to a paid data feed, so it is the one worth previewing before it writes.
  if (options['--dry-run']) {
    if (requested !== 'rates') {
      die('--dry-run is only supported for the rates job.');
    }
    const result = await runRatesPublish({ env: process.env, dryRun: true });
    console.log(`\n✔ rates dry run: ${JSON.stringify(result)}`);
    if (result.status === 'skipped') {
      console.log(`::notice::rates dry run skipped — ${result.reason}`);
    }
    return 0;
  }

  const { admin, db } = connect(options);
  const runners = {
    video: () => runVideoRefresh({ db, admin }),
    forecast: () => runForecastJob({ db, admin }),
    monitor: () => runFreshnessMonitor({ db, admin }),
    rates: () => runRatesPublish({ db, admin, env: process.env }),
  };
  // Where this run came from, so systemJobs/latest shows whether the cron or a
  // manual `npm run job:*` wrote the entry.
  const target = process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'cli';

  const selected = requested === 'all' ? ALL_JOBS : [requested];
  for (const name of selected) {
    console.log(`\n▶ ${name}`);
    // Every run writes systemJobs/latest.<job> { status, ranAt, result } — a
    // silent cron failure therefore shows up as status: "failed" with its error.
    const result = await runJobWithStatus({ name, runner: runners[name], db, admin, target });
    console.log(`✔ ${name}: ${JSON.stringify(result)}`);
    if (result && result.status === 'skipped' && result.reason === 'no-api-key') {
      console.log('::warning::YOUTUBE_API_KEY is not set; the video refresh had nothing to pick from.');
    }
  }

  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`\n✖ job failed: ${(error && error.stack) || error}\n`);
    process.exit(1);
  });
