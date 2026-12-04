'use strict';

// Alert delivery for the read-only freshness monitor.
//
// The monitor detects problems; this module actually reaches the owner without
// relying on a Cloud Logging alert policy. It POSTs a JSON payload to whatever
// webhook URL is configured in the function's environment
// (`ALERT_WEBHOOK_URL`), and understands the common chat webhooks out of the box.
//
// No Firebase imports and no npm dependencies: it uses the global fetch that
// Node 18+ (and the Functions Node 20 runtime) provides, and the fetch can be
// injected for tests. It never throws — a delivery failure is a result, not an
// exception, so the monitor can log it and retry on its next run.

const DEFAULT_TIMEOUT_MS = 10 * 1000;

const CHANNELS = ['slack', 'discord', 'googlechat', 'generic'];

/** Guesses the payload shape from the webhook URL, falling back to a generic JSON body. */
function detectChannel(url) {
  const value = typeof url === 'string' ? url.trim().toLowerCase() : '';
  if (!value) return 'generic';
  if (value.includes('hooks.slack.com')) return 'slack';
  if (value.includes('discord.com/api/webhooks') || value.includes('discordapp.com/api/webhooks')) {
    return 'discord';
  }
  if (value.includes('chat.googleapis.com')) return 'googlechat';
  return 'generic';
}

/**
 * Reads the alert configuration from an environment object.
 *
 * ALERT_WEBHOOK_URL      — incoming-webhook URL (Slack/Discord/Google Chat/any JSON endpoint)
 * ALERT_WEBHOOK_CHANNEL  — optional override: slack | discord | googlechat | generic
 * ALERT_WEBHOOK_TOKEN    — optional bearer token sent in the Authorization header
 * ALERT_LABEL            — optional label shown in the message (e.g. "production")
 * ALERT_WEBHOOK_TIMEOUT_MS — optional, 1000–30000
 */
function readAlertConfig(env = process.env) {
  const source = env || {};
  const url = typeof source.ALERT_WEBHOOK_URL === 'string' ? source.ALERT_WEBHOOK_URL.trim() : '';
  const declared = typeof source.ALERT_WEBHOOK_CHANNEL === 'string'
    ? source.ALERT_WEBHOOK_CHANNEL.trim().toLowerCase()
    : '';
  const timeout = Number(source.ALERT_WEBHOOK_TIMEOUT_MS);

  return {
    url,
    channel: CHANNELS.includes(declared) ? declared : detectChannel(url),
    token: typeof source.ALERT_WEBHOOK_TOKEN === 'string' ? source.ALERT_WEBHOOK_TOKEN.trim() : '',
    label: typeof source.ALERT_LABEL === 'string' ? source.ALERT_LABEL.trim() : '',
    timeoutMs: Number.isFinite(timeout) && timeout >= 1000 && timeout <= 30000
      ? timeout
      : DEFAULT_TIMEOUT_MS,
  };
}

/** Plain-text alert body. Kept markdown-neutral so every channel renders it. */
function buildMessage(issue, context = {}) {
  const code = issue && issue.code ? issue.code : 'UNKNOWN';
  const detail = issue && issue.message ? issue.message : 'The rate board failed a freshness check.';
  const lines = [`KRISHNA rate alert — ${code}`, detail];
  const board = context.rateDate
    ? `${context.rateDate} ${context.session || '(no session)'}`
    : 'no published board';
  lines.push(`Board: ${board}`);
  if (context.freshness) lines.push(`Freshness: ${context.freshness}`);
  if (context.expectedSession && context.istDate) {
    lines.push(`Expected: ${context.expectedSession} board for ${context.istDate}`);
  }
  if (context.istDate) {
    lines.push(`Checked: ${context.istDate} ${context.istTime || ''} IST`.replace(/\s+/g, ' ').trim());
  }
  if (context.label) lines.push(`Environment: ${context.label}`);
  lines.push('This is an automated monitor message. No rate value was written or changed.');
  return lines.join('\n');
}

/** Builds the channel-specific JSON body. */
function buildPayload(config, issue, context = {}, text = buildMessage(issue, context)) {
  const channel = config && config.channel ? config.channel : 'generic';
  if (channel === 'slack' || channel === 'googlechat') return { text };
  if (channel === 'discord') return { content: text };
  return {
    text,
    source: 'KRISHNA_INDORE',
    alert: {
      code: issue && issue.code ? issue.code : 'UNKNOWN',
      message: issue && issue.message ? issue.message : null,
    },
    monitor: {
      istDate: context.istDate || null,
      istTime: context.istTime || null,
      freshness: context.freshness || null,
      expectedSession: context.expectedSession || null,
      rateDate: context.rateDate || null,
      session: context.session || null,
      label: context.label || null,
    },
    rateValuesIncluded: false,
  };
}

/**
 * Posts one alert to the configured webhook.
 *
 * Returns { ok, channel, status?, error?, skipped? } and never throws.
 */
async function deliverAlert({
  config,
  issue,
  context = {},
  fetchImpl = globalThis.fetch,
  timeoutMs,
} = {}) {
  const resolved = config || readAlertConfig();
  const channel = resolved.channel || 'generic';

  if (!resolved.url) {
    return {
      ok: false,
      skipped: true,
      channel,
      error: 'ALERT_WEBHOOK_URL is not configured, so this alert was not delivered.',
    };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, channel, error: 'No fetch implementation is available in this runtime.' };
  }

  const headers = { 'Content-Type': 'application/json' };
  if (resolved.token) headers.Authorization = `Bearer ${resolved.token}`;

  const ms = Number.isFinite(timeoutMs) ? timeoutMs : resolved.timeoutMs || DEFAULT_TIMEOUT_MS;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), ms) : null;
  if (timer && typeof timer.unref === 'function') timer.unref();

  try {
    const response = await fetchImpl(resolved.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildPayload(resolved, issue, context)),
      signal: controller ? controller.signal : undefined,
    });

    const status = response && typeof response.status === 'number' ? response.status : 0;
    const success = response
      ? (typeof response.ok === 'boolean' ? response.ok : status >= 200 && status < 300)
      : false;

    if (!success) {
      return {
        ok: false,
        channel,
        status,
        error: `Webhook responded with HTTP ${status || 'unknown'}.`,
      };
    }
    return { ok: true, channel, status };
  } catch (error) {
    const message = (error && error.message) || String(error);
    const aborted = (error && error.name === 'AbortError') || /abort/i.test(message);
    return {
      ok: false,
      channel,
      error: aborted ? `Webhook timed out after ${ms} ms.` : `Webhook request failed: ${message}`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  CHANNELS,
  detectChannel,
  readAlertConfig,
  buildMessage,
  buildPayload,
  deliverAlert,
};
