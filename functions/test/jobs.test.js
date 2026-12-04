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

  const result = await runFreshnessMonitor({ db, admin: createAdminStub(), env: {} });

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
