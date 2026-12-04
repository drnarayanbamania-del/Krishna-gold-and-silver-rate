'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');
const {
  ValidationError,
  compareBoards,
  validatePublishRequest,
} = require('./rateValidation');
const { evaluateBoard } = require('./rateMonitor');
const { deliverAlert, readAlertConfig } = require('./rateAlerter');
const { buildForecast } = require('./forecast');
const { readAiConfig, writeAiNarrative } = require('./aiNarrative');
const { fetchMarketContext } = require('./marketData');
const {
  findTrendingGoldVideo,
  parseChannelAllowlist,
  youtubeGuardWarning,
  DEFAULT_MIN_VIEWS: YOUTUBE_DEFAULT_MIN_VIEWS,
} = require('./youtubeTrending');

admin.initializeApp();
const db = admin.firestore();

const SOURCE = 'KRISHNA_INDORE';
const SCHEMA_VERSION = 1;

// Read once per instance; ALERT_WEBHOOK_URL comes from the function environment
// (functions/.env or functions/.env.<projectId>), never from the source tree.
const alertConfig = readAlertConfig();
const aiConfig = readAiConfig();
const youtubeApiKey = (process.env.YOUTUBE_API_KEY || '').trim();
// Anti-spam filters for the daily pick: a real view floor (YOUTUBE_MIN_VIEWS,
// default 5000) and an optional channel allowlist (YOUTUBE_ALLOWED_CHANNELS,
// comma separated ids/@handles/names). Empty allowlist = every channel, which is
// the previous behaviour; the view floor always applies.
const youtubeMinViews = (() => {
  const parsed = Number.parseInt(String(process.env.YOUTUBE_MIN_VIEWS || ''), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : YOUTUBE_DEFAULT_MIN_VIEWS;
})();
const youtubeAllowedChannels = parseChannelAllowlist(process.env.YOUTUBE_ALLOWED_CHANNELS);

/**
 * Publishes the KRISHNA Indore rate board.
 *
 * Admin only: the caller must hold the server-managed custom claim `admin === true`.
 * Writes `publicRates/current` (the board the app displays) and an immutable
 * `rateHistory/{rateDate}_{session}` snapshot, plus an audit record. All three
 * happen in one transaction, so the app can never read a current board that has
 * no matching history entry.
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

/**
 * Read-only freshness monitor.
 *
 * Reads `publicRates/current` and its `rateHistory/{rateDate}_{session}` snapshot,
 * compares them against the IST clock, and records the result in `rateMonitorLogs`.
 * It never writes a rate: the only documents it creates are monitor logs and a
 * one-per-issue-per-day alert marker.
 *
 * Alerts are delivered by code: each newly raised issue is POSTed to the webhook
 * configured in `ALERT_WEBHOOK_URL` (Slack/Discord/Google Chat/any JSON endpoint)
 * and marked `delivered: true` in its alert document. An issue whose delivery
 * failed is retried on the next 30-minute run until the webhook accepts it, and
 * a missing webhook is reported instead of silently dropping the alert. The same
 * outcome is also written to Cloud Logging at ERROR severity, so a log-based
 * policy remains a useful second channel, not the only one.
 */
/**
 * Refreshes the video shown on the Rates tab.
 *
 * Runs daily at 07:00 IST, searches the last 7 days of Hindi gold/silver
 * prediction videos ordered by view count, drops anything whose title is not
 * about a metal + a prediction, and writes the most-watched one (Hindi titles
 * get a 1.4x boost) to `appContent/goldVideo` as `source: "auto"`, together with
 * its `thumbnailUrl` so the app card shows the video's own still.
 *
 * Spam/clickbait guard: a candidate needs at least `YOUTUBE_MIN_VIEWS` real views
 * (default 5000) and, when `YOUTUBE_ALLOWED_CHANNELS` is set, a channel on that
 * allowlist. If nothing passes, the stored video is left untouched.
 *
 * A manually pinned video always wins: if the document exists with any other
 * `source` value (or none), this job logs and leaves it alone, so the owner can
 * pin one video for as long as they like. Without `YOUTUBE_API_KEY` the job
 * skips and the app keeps showing the current/default video.
 */
exports.refreshGoldVideo = onSchedule(
  { schedule: 'every day 07:00', timeZone: 'Asia/Kolkata', retryCount: 1 },
  async () => {
    const ref = db.collection('appContent').doc('goldVideo');
    const existingSnapshot = await ref.get();
    const existing = existingSnapshot.exists ? existingSnapshot.data() || {} : null;

    if (existing && existing.source && existing.source !== 'auto') {
      console.log(`KRISHNA video: manual pin (${existing.source}) is set; skipping the daily trending refresh.`);
      return;
    }

    const guardWarning = youtubeGuardWarning({
      minViews: youtubeMinViews,
      allowedChannels: youtubeAllowedChannels,
    });
    if (guardWarning) console.warn(`KRISHNA video: ${guardWarning}`);

    const result = await findTrendingGoldVideo({
      apiKey: youtubeApiKey,
      minViews: youtubeMinViews,
      allowedChannels: youtubeAllowedChannels,
    });
    if (!result.ok) {
      console.warn(`KRISHNA video: trending refresh skipped — ${result.error}${result.skipped ? ' Set YOUTUBE_API_KEY in functions/.env.' : ''}`);
      return;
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
      `KRISHNA video: trending pick "${result.video.title}" (${result.video.channelTitle || 'unknown channel'}, ${result.video.viewCount} views, min ${youtubeMinViews}, allowlist ${youtubeAllowedChannels.length || 'off'}) → ${result.video.url}`,
    );
  },
);

/**
 * Rebuilds the 3–7 day outlook in `rateForecasts/latest`.
 *
 * Reads the already-published `rateHistory` boards plus live international
 * closes (COMEX gold/silver, DXY, USD/INR, US 10Y), computes the projection in
 * forecast.js, optionally asks a model for a short Hindi explanation, and writes
 * one public-read document. It never writes a rate: publishing stays in
 * publishRates. With no published board it still records a percent-only
 * direction and marks the document `no_published_rates`, so the app can say so
 * instead of showing a made-up price.
 */
exports.rateForecastJob = onSchedule(
  { schedule: 'every 6 hours', timeZone: 'Asia/Kolkata', retryCount: 0 },
  async () => {
    const now = new Date();
    const historySnapshot = await db
      .collection('rateHistory')
      .orderBy('updatedAt', 'desc')
      .limit(30)
      .get();
    const boards = historySnapshot.docs.map((doc) => doc.data()).filter(Boolean);

    let market = null;
    try {
      market = await fetchMarketContext();
    } catch (error) {
      console.error(`KRISHNA forecast: international data unavailable — ${(error && error.message) || error}`);
    }

    const forecast = buildForecast({ boards, market, now });

    if (aiConfig) {
      const narrative = await writeAiNarrative({ config: aiConfig, forecast, market });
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

    console.log(
      `KRISHNA forecast written (${forecast.status}, anchor ${forecast.anchorDate || 'none'}): ${forecast.summary}`,
    );
  },
);

exports.rateFreshnessMonitor = onSchedule(
  { schedule: 'every 30 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 },
  async () => {
    const now = new Date();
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

    // One alert document per issue per IST day, so a 30-minute schedule cannot spam.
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
      const outcome = await deliverAlert({ config: alertConfig, issue, context });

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
          .join(' | ')}${alertConfig.url ? '' : ' Set ALERT_WEBHOOK_URL in functions/.env to receive alerts.'}`,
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
  },
);
