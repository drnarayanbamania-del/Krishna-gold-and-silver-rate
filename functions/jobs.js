'use strict';

/**
 * The scheduled jobs (video, forecast, monitor, rates), written so they can run
 * anywhere a Firestore admin handle exists.
 *
 * `index.js` wraps each one in a Cloud Functions `onSchedule` (needs the Blaze
 * plan). `scripts/runJob.js` calls the very same functions from a plain Node
 * process, which is how the free Spark plan runs them: GitHub Actions does the
 * scheduling (.github/workflows/scheduled-jobs.yml) and the script writes with
 * a service account. One implementation, two runners.
 *
 * Every job takes `{ db, admin, env }`:
 *   db     — a Firestore instance (real or a test double)
 *   admin  — the firebase-admin module, used only for `Timestamp`
 *   env    — environment object to read settings from (defaults to process.env)
 */

const { evaluateBoard } = require('./rateMonitor');
const { deliverAlert, readAlertConfig } = require('./rateAlerter');
const { buildForecast } = require('./forecast');
const { readAiConfig, writeAiNarrative } = require('./aiNarrative');
const { fetchMarketContext } = require('./marketData');
const {
  findTrendingGoldVideo,
  parseChannelAllowlist,
  youtubeGuardWarning,
  DEFAULT_MIN_VIEWS,
} = require('./youtubeTrending');
const {
  readMetalsDevSettings,
  istClock,
  isWeekend,
  fetchIbjaAuthority,
  buildIbjaBoard,
  authorityIstDate,
} = require('./metalsDevRates');
const { publishBoard } = require('./publishBoard');

/**
 * YouTube settings read from the environment.
 *
 * YOUTUBE_API_KEY        — Data API key; without it the refresh skips.
 * YOUTUBE_MIN_VIEWS      — view floor for the daily pick (default 5000).
 * YOUTUBE_ALLOWED_CHANNELS — optional comma separated ids/@handles/names.
 */
function readYouTubeSettings(env = process.env) {
  const source = env || {};
  const parsed = Number.parseInt(String(source.YOUTUBE_MIN_VIEWS || ''), 10);
  return {
    apiKey: (source.YOUTUBE_API_KEY || '').trim(),
    minViews: Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_MIN_VIEWS,
    allowedChannels: parseChannelAllowlist(source.YOUTUBE_ALLOWED_CHANNELS),
  };
}

/**
 * Refreshes the video shown on the Rates tab.
 *
 * Searches the last 7 days of Hindi gold/silver prediction videos ordered by
 * view count, drops anything whose title is not about a metal + a prediction,
 * and writes the most-watched one (Hindi titles get a 1.4x boost) to
 * `appContent/goldVideo` as `source: "auto"`, together with its `thumbnailUrl`
 * so the app card shows the video's own still.
 *
 * Spam/clickbait guard: a candidate needs at least `YOUTUBE_MIN_VIEWS` real
 * views (default 5000) and, when `YOUTUBE_ALLOWED_CHANNELS` is set, a channel on
 * that allowlist. If nothing passes, the stored video is left untouched.
 *
 * A manually pinned video always wins: if the document exists with any other
 * `source` value (or none), this job logs and leaves it alone. Without
 * `YOUTUBE_API_KEY` the job skips and the app keeps showing the current video.
 */
async function runVideoRefresh({ db, admin, env = process.env, findVideo = findTrendingGoldVideo }) {
  const settings = readYouTubeSettings(env);
  const ref = db.collection('appContent').doc('goldVideo');
  const existingSnapshot = await ref.get();
  const existing = existingSnapshot.exists ? existingSnapshot.data() || {} : null;

  if (existing && existing.source && existing.source !== 'auto') {
    console.log(`KRISHNA video: manual pin (${existing.source}) is set; skipping the daily trending refresh.`);
    return { status: 'skipped', reason: 'manual-pin' };
  }

  const guardWarning = youtubeGuardWarning({
    minViews: settings.minViews,
    allowedChannels: settings.allowedChannels,
  });
  if (guardWarning) console.warn(`KRISHNA video: ${guardWarning}`);

  const result = await findVideo({
    apiKey: settings.apiKey,
    minViews: settings.minViews,
    allowedChannels: settings.allowedChannels,
  });
  if (!result.ok) {
    console.warn(
      `KRISHNA video: trending refresh skipped — ${result.error}${result.skipped ? ' Set YOUTUBE_API_KEY.' : ''}`,
    );
    return { status: 'skipped', reason: result.skipped ? 'no-api-key' : 'no-candidate', error: result.error };
  }

  const now = admin.firestore.Timestamp.now();
  await ref.set(
    {
      title: result.video.title.slice(0, 120),
      url: result.video.url,
      videoId: result.video.videoId,
      thumbnailUrl: result.video.thumbnailUrl || `https://img.youtube.com/vi/${result.video.videoId}/mqdefault.jpg`,
      channelTitle: result.video.channelTitle,
      viewCount: result.video.viewCount,
      publishedAt: result.video.publishedAt,
      source: 'auto',
      query: result.query,
      updatedAt: now,
    },
    { merge: true },
  );

  console.log(
    `KRISHNA video: trending pick "${result.video.title}" (${result.video.channelTitle || 'unknown channel'}, ${result.video.viewCount} views, min ${settings.minViews}, allowlist ${settings.allowedChannels.length || 'off'}) → ${result.video.url}`,
  );
  return { status: 'written', videoId: result.video.videoId, url: result.video.url };
}

/**
 * Rebuilds the 3–7 day outlook in `rateForecasts/latest`.
 *
 * Reads the already-published `rateHistory` boards plus live international
 * closes (COMEX gold/silver, DXY, USD/INR, US 10Y), computes the projection in
 * forecast.js, optionally asks a model for a short Hindi explanation, and writes
 * one public-read document. It never writes a rate: publishing stays in
 * publishRates (or scripts/seedFirestore.js). With no published board it still
 * records a percent-only direction and marks the document `no_published_rates`,
 * so the app can say so instead of showing a made-up price.
 */
async function runForecastJob({
  db,
  admin,
  env = process.env,
  fetchMarket = fetchMarketContext,
  narrate = writeAiNarrative,
}) {
  const now = new Date();
  const historySnapshot = await db.collection('rateHistory').orderBy('updatedAt', 'desc').limit(30).get();
  const boards = historySnapshot.docs.map((doc) => doc.data()).filter(Boolean);

  let market = null;
  try {
    market = await fetchMarket();
  } catch (error) {
    console.error(`KRISHNA forecast: international data unavailable — ${(error && error.message) || error}`);
  }

  const forecast = buildForecast({ boards, market, now });
  const aiConfig = readAiConfig(env);

  if (aiConfig) {
    const narrative = await narrate({ config: aiConfig, forecast, market });
    if (narrative.ok) {
      forecast.aiSummary = narrative.bullets;
      forecast.aiModel = narrative.model || null;
    } else {
      forecast.aiSummary = null;
      console.warn(`KRISHNA forecast: AI commentary skipped — ${narrative.error}`);
    }
  } else {
    console.warn('KRISHNA forecast: no AI_API_KEY/AI_BASE_URL/AI_MODEL set; writing data-only Hindi reasons.');
  }

  await db.collection('rateForecasts').doc('latest').set({
    ...forecast,
    generatedAt: admin.firestore.Timestamp.fromDate(now),
    generatedAtIso: now.toISOString(),
    boardsRead: boards.length,
  });

  console.log(`KRISHNA forecast written (${forecast.status}, anchor ${forecast.anchorDate || 'none'}): ${forecast.summary}`);
  return { status: forecast.status, anchorDate: forecast.anchorDate || null, boardsRead: boards.length };
}

/**
 * Read-only freshness monitor.
 *
 * Compares `publicRates/current` and its `rateHistory/{rateDate}_{session}`
 * snapshot against the IST clock and records the result in `rateMonitorLogs`.
 * It never writes a rate: the only documents it creates are monitor logs and a
 * one-per-issue-per-day alert marker.
 *
 * Each newly raised issue is POSTed to the webhook in `ALERT_WEBHOOK_URL`
 * (Slack/Discord/Google Chat/any JSON endpoint) and marked `delivered: true`.
 * A failed delivery is retried on the next run until the webhook accepts it, and
 * a missing webhook is reported instead of silently dropping the alert.
 */
async function runFreshnessMonitor({ db, admin, env = process.env, deliver = deliverAlert }) {
  const now = new Date();
  const alertConfig = readAlertConfig(env);
  const currentSnapshot = await db.collection('publicRates').doc('current').get();
  const current = currentSnapshot.exists ? currentSnapshot.data() : null;

  let snapshot = null;
  if (current && typeof current.rateDate === 'string' && typeof current.session === 'string') {
    const docId = `${current.rateDate}_${current.session}`;
    const historySnapshot = await db.collection('rateHistory').doc(docId).get();
    snapshot = historySnapshot.exists ? historySnapshot.data() : null;
  }

  const result = evaluateBoard({ current, snapshot, now });
  const runAt = admin.firestore.Timestamp.now();
  const runId = `${result.istDate.replace(/-/g, '')}-${result.istTime.replace(':', '')}`;
  const logs = db.collection('rateMonitorLogs');

  const context = {
    istDate: result.istDate,
    istTime: result.istTime,
    freshness: result.freshness,
    expectedSession: result.expectedSession,
    rateDate: current && current.rateDate ? current.rateDate : null,
    session: current && current.session ? current.session : null,
    label: alertConfig.label || null,
  };

  // One alert document per issue per IST day, so the schedule cannot spam.
  // Each document also carries its delivery state, which makes delivery retryable:
  // an issue already delivered today is skipped, one that failed is retried.
  const raised = [];
  const delivered = [];
  const undelivered = [];

  for (const issue of result.issues) {
    if (!issue.alert) continue;

    const alertRef = logs.doc(`alert-${result.istDate}-${issue.code}`);
    const existingSnapshot = await alertRef.get();
    const existing = existingSnapshot.exists ? existingSnapshot.data() || {} : null;

    if (existing && existing.delivered === true) continue;

    if (!existing) {
      try {
        await alertRef.create({
          kind: 'alert',
          code: issue.code,
          message: issue.message,
          istDate: result.istDate,
          istTime: result.istTime,
          freshness: result.freshness,
          expectedSession: result.expectedSession,
          rateDate: context.rateDate,
          session: context.session,
          runAt,
          delivered: false,
          deliveryAttempts: 0,
        });
        raised.push(issue);
      } catch (error) {
        // code 6 = ALREADY_EXISTS: a concurrent run created it first; it owns delivery.
        if (error && error.code === 6) continue;
        throw error;
      }
    }

    const attempts = Number(existing && existing.deliveryAttempts) + 1 || 1;
    const outcome = await deliver({ config: alertConfig, issue, context });

    await alertRef.set(
      {
        deliveryAttempts: Number.isFinite(attempts) ? attempts : 1,
        delivered: outcome.ok === true,
        deliveredAt: outcome.ok ? admin.firestore.Timestamp.now() : null,
        deliveryChannel: outcome.channel || null,
        lastDeliveryError: outcome.ok ? null : outcome.error || 'Unknown delivery failure.',
      },
      { merge: true },
    );

    if (outcome.ok) delivered.push(issue);
    else undelivered.push({ issue, error: outcome.error, skipped: outcome.skipped === true });
  }

  await logs.doc(runId).set({
    kind: 'run',
    istDate: result.istDate,
    istTime: result.istTime,
    freshness: result.freshness,
    expectedSession: result.expectedSession,
    waiting: result.waiting,
    rateDate: current && current.rateDate ? current.rateDate : null,
    session: current && current.session ? current.session : null,
    status: result.issues.some((issue) => issue.alert) ? 'alert' : 'ok',
    issues: result.issues.map((issue) => ({ code: issue.code, message: issue.message })),
    alertChannel: alertConfig.url ? alertConfig.channel : 'none',
    alertsRaised: raised.map((issue) => issue.code),
    alertsDelivered: delivered.map((issue) => issue.code),
    alertsUndelivered: undelivered.map((entry) => ({
      code: entry.issue.code,
      error: entry.error || 'Unknown delivery failure.',
    })),
    runAt,
  });

  if (undelivered.length > 0) {
    console.error(
      `KRISHNA rate freshness alert NOT DELIVERED (${result.istDate} ${result.istTime} IST): ${undelivered
        .map((entry) => `${entry.issue.code} — ${entry.error}`)
        .join(' | ')}${alertConfig.url ? '' : ' Set ALERT_WEBHOOK_URL to receive alerts.'}`,
    );
  } else if (raised.length > 0 || delivered.length > 0) {
    console.error(
      `KRISHNA rate freshness alert delivered via ${alertConfig.channel} (${result.istDate} ${result.istTime} IST): ${(
        raised.length > 0 ? raised : delivered
      )
        .map((issue) => `${issue.code} — ${issue.message}`)
        .join(' | ')}`,
    );
  } else if (result.issues.some((issue) => issue.alert)) {
    console.warn(
      `KRISHNA rate freshness still failing (${result.istDate} ${result.istTime} IST): ${result.issues
        .filter((issue) => issue.alert)
        .map((issue) => issue.code)
        .join(', ')} — already alerted and delivered today.`,
    );
  } else {
    console.log(
      `KRISHNA rate board ${result.freshness} (${result.istDate} ${result.istTime} IST, expected ${result.expectedSession}).`,
    );
  }

  return {
    status: 'logged',
    freshness: result.freshness,
    alertsRaised: raised.map((issue) => issue.code),
    alertsUndelivered: undelivered.map((entry) => entry.issue.code),
  };
}

/**
 * Publishes today's IBJA board, twice a day, from the metals.dev authority feed.
 *
 * Guards, in order:
 *   - no `METALS_DEV_API_KEY` → skip (never a guessed rate);
 *   - Saturday/Sunday (IST) → skip, IBJA does not publish;
 *   - the payload's own timestamp is not today (IST) → skip: a holiday or the
 *     session is not out yet, so the app keeps showing the previous board as
 *     stale instead of us relabelling yesterday's numbers as today's;
 *   - only an AM value exists after the PM cut-off → skip rather than publish a
 *     board the app would immediately mark stale.
 *
 * The rows themselves come from buildIbjaBoard: 999/995/916/750/585 gold per
 * 10 g and silver 999 per kg, BUY = SELL = the IBJA benchmark, with purities the
 * feed does not carry derived from 999 and listed in `derivedPurities`.
 *
 * `dryRun: true` fetches and prints the board (and validates it the same way)
 * but writes nothing, which is how the workflow's dry-run input works.
 */
async function runRatesPublish({
  db,
  admin,
  env = process.env,
  now = new Date(),
  dryRun = false,
  fetchAuthority = fetchIbjaAuthority,
}) {
  const settings = readMetalsDevSettings(env);
  const clock = istClock(now);

  if (!settings.apiKey) {
    console.warn('KRISHNA rates: METALS_DEV_API_KEY is not set; skipping the automatic IBJA publish.');
    return { status: 'skipped', reason: 'no-api-key' };
  }

  if (isWeekend(now)) {
    console.log(`KRISHNA rates: ${clock.date} is a weekend and IBJA publishes nothing; nothing written.`);
    return { status: 'skipped', reason: 'weekend', istDate: clock.date };
  }

  const authority = await fetchAuthority({ settings });

  // Diagnostic for the first real call: names only, never the values and never
  // the request (which carries the API key), so a parser mismatch is obvious
  // without leaking anything into the workflow log.
  if (dryRun) {
    const rateKeys = Object.keys((authority && authority.rates) || {}).sort();
    console.log(
      `KRISHNA rates dry run: metals.dev returned ${rateKeys.length} rate key(s): ${rateKeys.join(', ') || '(none)'}`,
    );
  }

  const dataDate = authorityIstDate(authority);
  if (!dataDate) {
    throw new Error('The IBJA payload has no usable timestamp, so its date cannot be confirmed.');
  }
  if (dataDate !== clock.date) {
    console.log(
      `KRISHNA rates: the IBJA feed is dated ${dataDate}, not today (${clock.date}) — market holiday or the session is not out yet; nothing written.`,
    );
    return { status: 'skipped', reason: 'holiday-or-no-publish', istDate: clock.date, dataDate };
  }

  const { payload, meta } = buildIbjaBoard({ authority, now });
  if (payload.session === 'AM' && clock.hour >= 15) {
    console.log(
      `KRISHNA rates: only the AM board is available at ${clock.date} ${clock.hour}:${String(clock.minute).padStart(2, '0')} IST ` +
        `(feed timestamp ${meta.authorityTimestamp || 'missing'}, and no _pm keys); skipping instead of publishing an AM number as PM.`,
    );
    return { status: 'skipped', reason: 'am-only', istDate: clock.date, dataDate };
  }

  const summary = {
    status: dryRun ? 'dry-run' : 'published',
    rateDate: payload.rateDate,
    session: payload.session,
    rateCount: payload.rates.length,
    basis: meta.basis,
    derivedPurities: meta.derivedPurities,
    authorityTimestamp: meta.authorityTimestamp,
  };

  if (dryRun) {
    console.log(`KRISHNA rates (dry run — nothing written):\n${JSON.stringify(payload, null, 2)}`);
    if (meta.derivedPurities.length > 0) {
      console.log(`  derived from 999 by purity ratio: ${meta.derivedPurities.join(', ')}`);
    }
    return summary;
  }

  const published = await publishBoard({
    db,
    admin,
    payload,
    enteredBy: 'runJob:rates',
    action: 'publishRatesIbja',
    meta,
  });

  console.log(
    `KRISHNA rates: published ${payload.rateDate} ${payload.session} → publicRates/current, rateHistory/${published.docId} ` +
      `(${payload.rates.map((rate) => `${rate.id}=₹${rate.sell}`).join(', ')}; basis ${meta.basis}` +
      `${meta.derivedPurities.length > 0 ? `; derived ${meta.derivedPurities.join('/')}` : ''}).`,
  );

  return { ...summary, docId: published.docId };
}

const STATUS_COLLECTION = 'systemJobs';
const STATUS_DOC = 'latest';

/**
 * Records the outcome of one job run in `systemJobs/latest`.
 *
 * The document holds one field per job (video, forecast, monitor), merged on
 * every run, so the owner can look at a single document and see whether each
 * scheduled job really ran, when, and what it produced — a silent failure shows
 * up as `status: "failed"` with the error message. Nothing is invented: values
 * come from the run that just finished.
 */
async function recordJobStatus({
  db,
  admin,
  name,
  status,
  startedAt,
  finishedAt,
  result = null,
  error = null,
  target = 'cli',
}) {
  const ranAt = admin.firestore.Timestamp.fromDate(startedAt);
  const finished = admin.firestore.Timestamp.fromDate(finishedAt);
  const normalized = status === 'failed' ? 'failed' : status === 'skipped' ? 'skipped' : 'ok';
  const entry = {
    status: normalized,
    ranAt,
    finishedAt: finished,
    durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    // A failed run keeps no result summary; skipped/ok runs keep theirs.
    result: normalized === 'failed' || result === undefined ? null : result,
    error: error ? String((error && error.message) || error).slice(0, 500) : null,
    target,
  };

  await db
    .collection(STATUS_COLLECTION)
    .doc(STATUS_DOC)
    .set({ [name]: entry, updatedAt: finished }, { merge: true });

  return entry;
}

/**
 * Runs one job and records its outcome, so a cron failure is visible in
 * Firestore instead of only in the workflow log. The status write never hides
 * the job's own error: if the write itself fails, the job error still wins.
 */
async function runJobWithStatus({ name, runner, db, admin, target = 'cli', clock = () => new Date() }) {
  const startedAt = clock();

  try {
    const result = await runner();
    const status = result && result.status === 'skipped' ? 'skipped' : 'ok';
    await recordJobStatus({ db, admin, name, status, startedAt, finishedAt: clock(), result, target });
    return result;
  } catch (error) {
    try {
      await recordJobStatus({
        db,
        admin,
        name,
        status: 'failed',
        startedAt,
        finishedAt: clock(),
        error,
        target,
      });
    } catch (statusError) {
      console.error(`KRISHNA jobs: could not record the failed ${name} run — ${statusError}`);
    }
    throw error;
  }
}

module.exports = {
  readYouTubeSettings,
  runVideoRefresh,
  runForecastJob,
  runFreshnessMonitor,
  runRatesPublish,
  recordJobStatus,
  runJobWithStatus,
};
