'use strict';

/**
 * Tests for jobs.js — the three scheduled jobs that the Cloud Functions
 * schedules and the free-plan runner (scripts/runJob.js) share.
 *
 * They run against a tiny in-memory Firestore double, so no credentials, no
 * network and no emulator are needed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  readYouTubeSettings,
  runVideoRefresh,
  runForecastJob,
  runFreshnessMonitor,
  runRatesPublish,
  recordJobStatus,
  runJobWithStatus,
} = require('../jobs');

/** Timestamp stand-in: jobs only ever store it or call toDate(). */
function createAdminStub() {
  return {
    firestore: {
      Timestamp: {
        now: () => ({ toDate: () => new Date() }),
        fromDate: (date) => ({ toDate: () => date }),
      },
    },
  };
}

/** Minimal Firestore double: collection/doc get, set (with merge) and create. */
function createDb(initial = {}) {
  const store = new Map(Object.entries(initial));

  function docApi(collectionName, id) {
    const key = `${collectionName}/${id}`;
    return {
      id,
      async get() {
        return { exists: store.has(key), data: () => store.get(key) };
      },
      async set(data, options = {}) {
        const previous = options && options.merge ? store.get(key) || {} : {};
        store.set(key, { ...previous, ...data });
      },
      async create(data) {
        if (store.has(key)) {
          const error = new Error('ALREADY_EXISTS');
          error.code = 6;
          throw error;
        }
        store.set(key, { ...data });
      },
    };
  }

  return {
    store,
    /** Enough of a transaction for publishBoard: reads through, then writes. */
    async runTransaction(fn) {
      const pending = [];
      const transaction = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data) {
          pending.push(ref.set(data));
        },
      };
      const result = await fn(transaction);
      await Promise.all(pending);
      return result;
    },
    collection(name) {
      return {
        doc: (id) => docApi(name, id),
        orderBy: () => ({
          limit: (count) => ({
            async get() {
              const docs = [...store.entries()]
                .filter(([key]) => key.startsWith(`${name}/`))
                .map(([key, value]) => ({ id: key.slice(name.length + 1), data: () => value }))
                .slice(0, count);
              return { docs };
            },
          }),
        }),
      };
    },
  };
}

test('readYouTubeSettings: defaults, env overrides and allowlist', () => {
  const defaults = readYouTubeSettings({});
  assert.equal(defaults.apiKey, '');
  assert.equal(defaults.minViews, 5000);
  assert.deepEqual(defaults.allowedChannels, []);

  const custom = readYouTubeSettings({
    YOUTUBE_API_KEY: ' key ',
    YOUTUBE_MIN_VIEWS: '12000',
    YOUTUBE_ALLOWED_CHANNELS: 'UCabc123, @GoldChannel',
  });
  assert.equal(custom.apiKey, 'key');
  assert.equal(custom.minViews, 12000);
  assert.deepEqual(custom.allowedChannels, ['UCabc123', 'GoldChannel']);
});

test('runVideoRefresh: a manual pin is never overwritten', async () => {
  const db = createDb({
    'appContent/goldVideo': {
      title: 'Pinned by owner',
      url: 'https://www.youtube.com/watch?v=pzqooWfIhM4',
      source: 'manual',
    },
  });
  let called = false;

  const result = await runVideoRefresh({
    db,
    admin: createAdminStub(),
    env: { YOUTUBE_API_KEY: 'key' },
    findVideo: async () => {
      called = true;
      return { ok: false, error: 'should not run' };
    },
  });

  assert.equal(called, false);
  assert.equal(result.reason, 'manual-pin');
  assert.equal(db.store.get('appContent/goldVideo').source, 'manual');
});

test('runVideoRefresh: no API key means skip, without touching the document', async () => {
  const db = createDb();

  const result = await runVideoRefresh({ db, admin: createAdminStub(), env: {} });

  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'no-api-key');
  assert.equal(db.store.has('appContent/goldVideo'), false);
});

test('runVideoRefresh: writes the picked video with its thumbnail', async () => {
  const db = createDb();
  const written = {};

  const result = await runVideoRefresh({
    db,
    admin: createAdminStub(),
    env: { YOUTUBE_API_KEY: 'key', YOUTUBE_MIN_VIEWS: '4000' },
    findVideo: async () => {
      written.query = 'gold prediction today';
      return {
        ok: true,
        query: 'gold prediction today',
        video: {
          title: 'सोना कल कितना महंगा?',
          url: 'https://www.youtube.com/watch?v=abc123',
          videoId: 'abc123',
          thumbnailUrl: '',
          channelTitle: 'Gold Channel',
          viewCount: 98765,
          publishedAt: '2026-12-01T10:00:00Z',
        },
      };
    },
  });

  assert.equal(result.status, 'written');
  const doc = db.store.get('appContent/goldVideo');
  assert.equal(doc.source, 'auto');
  assert.equal(doc.videoId, 'abc123');
  assert.equal(doc.thumbnailUrl, 'https://img.youtube.com/vi/abc123/mqdefault.jpg');
  assert.equal(doc.viewCount, 98765);
});

test('runForecastJob: with no published board it records no_published_rates', async () => {
  const db = createDb();

  const result = await runForecastJob({
    db,
    admin: createAdminStub(),
    env: {},
    fetchMarket: async () => null,
  });

  assert.equal(result.status, 'no_published_rates');
  assert.equal(result.boardsRead, 0);
  const doc = db.store.get('rateForecasts/latest');
  assert.equal(doc.status, 'no_published_rates');
  assert.equal(doc.boardsRead, 0);
  assert.equal(doc.aiSummary, null);
  assert.ok(doc.generatedAtIso);
});

test('runFreshnessMonitor: logs a run and never writes a rate', async () => {
  const db = createDb();

  // 11:30 IST: after the AM deadline, a missing board must raise one alert.
  const result = await runFreshnessMonitor({
    db,
    admin: createAdminStub(),
    env: {},
    now: new Date('2026-12-04T06:00:00.000Z'),
  });

  assert.equal(result.status, 'logged');
  assert.equal(result.freshness, 'MISSING');
  assert.equal(db.store.has('publicRates/current'), false);

  const runKeys = [...db.store.keys()].filter(
    (key) => key.startsWith('rateMonitorLogs/') && db.store.get(key).kind === 'run',
  );
  assert.equal(runKeys.length, 1);
  const run = db.store.get(runKeys[0]);
  assert.equal(run.freshness, 'MISSING');
  assert.equal(run.alertChannel, 'none');
  // A missing board raises one alert marker for the day; delivery is skipped
  // because no webhook is configured, and the marker stays undelivered.
  const alertKeys = [...db.store.keys()].filter(
    (key) => key.startsWith('rateMonitorLogs/') && db.store.get(key).kind === 'alert',
  );
  assert.equal(alertKeys.length, 1);
  assert.equal(db.store.get(alertKeys[0]).delivered, false);
});

test('runJobWithStatus: a good run is recorded in systemJobs/latest', async () => {
  const db = createDb();
  const admin = createAdminStub();
  const at = new Date('2026-12-04T02:00:00Z');

  const result = await runJobWithStatus({
    name: 'forecast',
    runner: async () => ({ status: 'no_published_rates', boardsRead: 0 }),
    db,
    admin,
    target: 'github-actions',
    clock: () => at,
  });

  assert.equal(result.status, 'no_published_rates');
  const entry = db.store.get('systemJobs/latest').forecast;
  assert.equal(entry.status, 'ok');
  assert.equal(entry.target, 'github-actions');
  assert.equal(entry.error, null);
  assert.equal(entry.durationMs, 0);
  assert.deepEqual(entry.result, { status: 'no_published_rates', boardsRead: 0 });
  assert.ok(entry.ranAt);
  assert.ok(db.store.get('systemJobs/latest').updatedAt);
});

test('runJobWithStatus: a skipped job is recorded as skipped with its reason', async () => {
  const db = createDb();

  await runJobWithStatus({
    name: 'video',
    runner: async () => ({ status: 'skipped', reason: 'no-api-key' }),
    db,
    admin: createAdminStub(),
  });

  const entry = db.store.get('systemJobs/latest').video;
  assert.equal(entry.status, 'skipped');
  assert.deepEqual(entry.result, { status: 'skipped', reason: 'no-api-key' });
  assert.equal(entry.target, 'cli');
});

test('runJobWithStatus: a crash is recorded as failed and still rethrown', async () => {
  const db = createDb();

  await assert.rejects(
    runJobWithStatus({
      name: 'monitor',
      runner: async () => {
        throw new Error('boom: quota exceeded');
      },
      db,
      admin: createAdminStub(),
    }),
    /boom: quota exceeded/,
  );

  const entry = db.store.get('systemJobs/latest').monitor;
  assert.equal(entry.status, 'failed');
  assert.equal(entry.result, null);
  assert.match(entry.error, /boom: quota exceeded/);
});

/** 12:45 IST on Friday 4 Dec 2026, with the IBJA feed dated the same day. */
const AM_RUN = new Date('2026-12-04T07:15:00.000Z');
const IBJA_PAYLOAD = {
  status: 'success',
  authority: 'ibja',
  currency: 'INR',
  unit: 'g',
  timestamp: '2026-12-04T06:35:00.000Z',
  rates: { ibja_gold: 12900, ibja_silver: 155 },
};

function ibjaFetcher(payload = IBJA_PAYLOAD, calls = []) {
  return async ({ settings }) => {
    calls.push(settings);
    return payload;
  };
}

test('runRatesPublish: without METALS_DEV_API_KEY it skips instead of guessing', async () => {
  const db = createDb();
  let called = false;

  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: {},
    now: AM_RUN,
    fetchAuthority: async () => {
      called = true;
      return IBJA_PAYLOAD;
    },
  });

  assert.equal(called, false);
  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'no-api-key');
  assert.equal(db.store.has('publicRates/current'), false);
});

test('runRatesPublish: weekends are skipped without calling the API', async () => {
  const db = createDb();
  const calls = [];

  // Saturday 5 Dec 2026, 12:45 IST.
  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: new Date('2026-12-05T07:15:00.000Z'),
    fetchAuthority: ibjaFetcher(IBJA_PAYLOAD, calls),
  });

  assert.equal(calls.length, 0);
  assert.equal(result.reason, 'weekend');
  assert.equal(db.store.has('publicRates/current'), false);
});

test('runRatesPublish: a feed dated yesterday (holiday) is skipped, not relabelled', async () => {
  const db = createDb();

  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: AM_RUN,
    fetchAuthority: ibjaFetcher({ ...IBJA_PAYLOAD, timestamp: '2026-12-03T06:35:00.000Z' }),
  });

  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'holiday-or-no-publish');
  assert.equal(result.dataDate, '2026-12-03');
  assert.equal(db.store.has('publicRates/current'), false);
});

test('runRatesPublish: publishes the board through the shared writer', async () => {
  const db = createDb();

  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: AM_RUN,
    fetchAuthority: ibjaFetcher(),
  });

  assert.equal(result.status, 'published');
  assert.equal(result.session, 'AM');
  assert.equal(result.rateDate, '2026-12-04');
  assert.equal(result.docId, '2026-12-04_AM');

  const current = db.store.get('publicRates/current');
  const history = db.store.get('rateHistory/2026-12-04_AM');
  assert.equal(current.rates.length, 6);
  assert.equal(current.basis, 'ibja');
  assert.equal(current.enteredBy, 'runJob:rates');
  assert.deepEqual(history.rates, current.rates);

  const audits = [...db.store.entries()].filter(([key]) => key.startsWith('adminAuditLogs/'));
  assert.equal(audits.length, 1);
  assert.equal(audits[0][1].action, 'publishRatesIbja');
});

test('runRatesPublish: the same date+session is never published twice', async () => {
  const db = createDb();
  const args = {
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: AM_RUN,
    fetchAuthority: ibjaFetcher(),
  };

  await runRatesPublish(args);
  await assert.rejects(runRatesPublish(args), /already published as 2026-12-04_AM/);
  assert.equal(db.store.get('publicRates/current').rates.length, 6);
});

test('runRatesPublish: an AM-only feed after the PM cut-off is skipped', async () => {
  const db = createDb();

  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: new Date('2026-12-04T13:15:00.000Z'), // 18:45 IST
    fetchAuthority: ibjaFetcher({
      ...IBJA_PAYLOAD,
      timestamp: '2026-12-04T12:35:00.000Z',
      rates: { ibja_gold_999_am: 12900, ibja_silver_999_am: 155 },
    }),
  });

  assert.equal(result.reason, 'am-only');
  assert.equal(db.store.has('publicRates/current'), false);
});

test('runRatesPublish: 18:45 with a generic feed still on the morning value is skipped', async () => {
  const db = createDb();

  // No _am/_pm keys, and the payload's timestamp is 12:05 IST — an AM figure.
  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: new Date('2026-12-04T13:15:00.000Z'), // 18:45 IST
    fetchAuthority: ibjaFetcher({
      ...IBJA_PAYLOAD,
      timestamp: '2026-12-04T06:35:00.000Z',
      rates: { ibja_gold: 12900, ibja_silver: 155 },
    }),
  });

  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'am-only');
  assert.equal(db.store.has('publicRates/current'), false);
});

test('runRatesPublish: 18:45 with an evening generic feed publishes a PM board', async () => {
  const db = createDb();

  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: new Date('2026-12-04T13:15:00.000Z'), // 18:45 IST
    fetchAuthority: ibjaFetcher({
      ...IBJA_PAYLOAD,
      timestamp: '2026-12-04T12:35:00.000Z', // 18:05 IST
      rates: { ibja_gold: 12950, ibja_silver: 156 },
    }),
  });

  assert.equal(result.status, 'published');
  assert.equal(result.session, 'PM');
  assert.equal(result.docId, '2026-12-04_PM');
  assert.equal(db.store.get('publicRates/current').rates[0].buy, 129500);
});

test('runRatesPublish: dry run logs the rate key names only', async () => {
  const logs = [];
  const original = console.log;
  console.log = (...parts) => logs.push(parts.join(' '));

  try {
    await runRatesPublish({
      db: createDb(),
      admin: createAdminStub(),
      env: { METALS_DEV_API_KEY: 'key' },
      now: AM_RUN,
      dryRun: true,
      fetchAuthority: ibjaFetcher({
        ...IBJA_PAYLOAD,
        rates: { ibja_gold: 12900, ibja_silver: 155, ibja_platinum: 4700 },
      }),
    });
  } finally {
    console.log = original;
  }

  const keyLine = logs.find((line) => line.includes('rate key(s)'));
  assert.ok(keyLine, 'the dry run should log the response\'s rate keys');
  assert.match(keyLine, /3 rate key\(s\): ibja_gold, ibja_platinum, ibja_silver/);
  // Names only: the diagnostic line must not carry a rate value or the API key.
  assert.equal(/12900|155|4700|stub-key/.test(keyLine), false);
});

test('runRatesPublish: dry run prints the board and writes nothing', async () => {
  const db = createDb();

  const result = await runRatesPublish({
    db,
    admin: createAdminStub(),
    env: { METALS_DEV_API_KEY: 'key' },
    now: AM_RUN,
    dryRun: true,
    fetchAuthority: ibjaFetcher(),
  });

  assert.equal(result.status, 'dry-run');
  assert.equal(result.rateCount, 6);
  assert.equal(db.store.size, 0);
});

test('recordJobStatus: entries merge so one document holds every job', async () => {
  const db = createDb();
  const admin = createAdminStub();
  const ranAt = new Date('2026-12-04T02:00:00Z');
  const finishedAt = new Date('2026-12-04T02:00:02Z');

  await recordJobStatus({ db, admin, name: 'video', status: 'ok', startedAt: ranAt, finishedAt, result: { ok: 1 } });
  await recordJobStatus({ db, admin, name: 'forecast', status: 'ok', startedAt: ranAt, finishedAt });

  const doc = db.store.get('systemJobs/latest');
  assert.equal(doc.video.status, 'ok');
  assert.equal(doc.forecast.status, 'ok');
  assert.equal(doc.video.durationMs, 2000);
  assert.equal(doc.forecast.result, null);
});
