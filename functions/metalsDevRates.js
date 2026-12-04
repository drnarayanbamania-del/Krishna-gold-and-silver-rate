'use strict';

/**
 * IBJA gold and silver rates from the metals.dev "authority" endpoint.
 *
 * Why this source: IBJA (India Bullion and Jewellers Association) is the Indian
 * benchmark the app's board already imitates — 999/995/916/750/585 gold and 999
 * silver, published twice a day (AM ~12:00, PM ~17:00 IST) and not at all on
 * Saturdays, Sundays and central-government holidays. metals.dev exposes that
 * feed as JSON (`authority=ibja`) on every plan, including the free one.
 *
 * The API contract is read defensively because the authority payload may carry a
 * single `ibja_gold` value or session- and purity-wise keys (`ibja_gold_916_am`
 * …). Whatever is missing is derived from the 999 value by the purity ratio
 * (industry-standard arithmetic, never an invented price) and reported in the
 * record as `derivedPurities` so the board says what came from where.
 *
 * Settings (environment):
 *   METALS_DEV_API_KEY   required; without it the job skips instead of guessing
 *   METALS_DEV_BASE_URL  default https://api.metals.dev (tests point it at a stub)
 *   METALS_DEV_CURRENCY  default INR
 *   METALS_DEV_UNIT      default g — converted to ₹/10g and ₹/kg below
 */

const DEFAULT_BASE_URL = 'https://api.metals.dev';
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** The rows the app renders, in display order. */
const GOLD_PURITIES = Object.freeze([999, 995, 916, 750, 585]);
/** Plausibility band for one board row, in ₹ per 10 g / per kg. */
const GOLD_MIN = 10000;
const GOLD_MAX = 1000000;
const SILVER_MIN = 5000;
const SILVER_MAX = 5000000;

function readMetalsDevSettings(env = process.env) {
  const source = env || {};
  return {
    apiKey: String(source.METALS_DEV_API_KEY || '').trim(),
    baseUrl: String(source.METALS_DEV_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, ''),
    currency: String(source.METALS_DEV_CURRENCY || 'INR').trim().toUpperCase(),
    unit: String(source.METALS_DEV_UNIT || 'g').trim(),
  };
}

/** Today's date and hour in Asia/Kolkata, plus the weekday (0 = Sunday). */
function istClock(now = new Date()) {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  return {
    date: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
  };
}

function isWeekend(now = new Date()) {
  const { weekday } = istClock(now);
  return weekday === 0 || weekday === 6;
}

/**
 * The authority URL. The key travels in the query, as metals.dev documents, and
 * never appears in an error message thrown from here.
 */
function authorityUrl({ baseUrl, apiKey, currency, unit, authority = 'ibja' }) {
  const params = new URLSearchParams({
    api_key: apiKey,
    authority,
    currency,
    unit,
  });
  return `${baseUrl}/v1/metal/authority?${params.toString()}`;
}

/** Calls the authority endpoint and returns the parsed body. */
async function fetchIbjaAuthority({ settings, fetchImpl = fetch, authority = 'ibja' } = {}) {
  const url = authorityUrl({ ...settings, authority });

  let response;
  try {
    response = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  } catch (error) {
    throw new Error(`metals.dev request failed — ${(error && error.message) || error}`);
  }

  if (!response.ok) {
    throw new Error(`metals.dev HTTP ${response.status} for the ${authority} authority.`);
  }

  const body = await response.json();
  if (!body || body.status !== 'success') {
    const code = (body && body.error_code) || 'unknown';
    const message = (body && body.error_message) || 'no error message';
    throw new Error(`metals.dev returned an error (${code}): ${message}`);
  }

  return body;
}

/**
 * Finds one rate in the authority payload for a set of accepted key stems.
 * Returns `{ generic, AM, PM }` where a value may be null.
 */
function lookup(rates, stems) {
  const found = { generic: null, AM: null, PM: null };

  for (const [key, raw] of Object.entries(rates || {})) {
    const match = /^(.*?)(?:_(am|pm))?$/i.exec(key);
    if (!match) continue;
    const stem = match[1].toLowerCase();
    const session = match[2] ? match[2].toUpperCase() : null;
    if (!stems.includes(stem)) continue;

    const value = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(value) || value <= 0) continue;

    if (session === 'AM' || session === 'PM') found[session] = value;
    else found.generic = value;
  }

  return found;
}

function anyValue(entry) {
  return entry.generic ?? entry.PM ?? entry.AM ?? null;
}

/** IBJA polls the PM rate between 16:40 and 16:50 IST, so a PM figure appears from ~17:00. */
const PM_PUBLISH_HOUR_IST = 17;

/** The hour (IST) of the payload's own timestamp, or null when it cannot be read. */
function timestampIstHour(timestamp) {
  if (typeof timestamp !== 'string') return null;
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return null;
  return istClock(parsed).hour;
}

/**
 * Which session a payload belongs to.
 *
 * Session-suffixed keys are authoritative: `_pm` present (and no `_am`) means PM,
 * `_am` alone means AM, both means the clock picks.
 *
 * A payload with only generic keys (`ibja_gold` / `ibja_silver`) carries no label,
 * so the clock alone would be a lie: at 18:45 the feed may still hold the 12:05
 * value, and calling that "PM" would show an AM number in the app as `● LIVE PM`.
 * For that case the payload's own timestamp decides — before the ~17:00 IST PM
 * poll it is an AM figure, and an unreadable timestamp is treated as AM, which
 * makes the job refuse to publish a PM board instead of guessing.
 */
function resolveSession({ rates, timestamp, now = new Date() } = {}) {
  const probeStems = ['ibja_gold', 'ibja_gold_999', 'ibja_silver', 'ibja_silver_999'];
  let hasAm = false;
  let hasPm = false;

  for (const [key] of Object.entries(rates || {})) {
    if (!/^ibja_(gold|silver)/i.test(key)) continue;
    if (!probeStems.some((stem) => key.toLowerCase().startsWith(stem))) continue;
    if (/_am$/i.test(key)) hasAm = true;
    if (/_pm$/i.test(key)) hasPm = true;
  }

  if (hasPm && !hasAm) return 'PM';
  if (hasAm && !hasPm) return 'AM';
  if (hasAm && hasPm) return istClock(now).hour < 15 ? 'AM' : 'PM';

  const observedHour = timestampIstHour(timestamp);
  if (observedHour === null) return 'AM';
  return observedHour >= PM_PUBLISH_HOUR_IST ? 'PM' : 'AM';
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function assertPlausible(label, value, min, max) {
  if (!(value >= min && value <= max)) {
    throw new Error(
      `${label} came out as ${value}, outside the plausible ₹${min}–₹${max} band — ` +
        'check METALS_DEV_CURRENCY/METALS_DEV_UNIT (expected INR and g). Nothing was published.',
    );
  }
}

/**
 * Builds a publishable board from one authority payload.
 *
 * @returns {{ payload: {rateDate, session, rates}, meta: object }}
 *   `payload` is exactly what publishBoard/validatePublishRequest accepts.
 */
function buildIbjaBoard({ authority, now = new Date() } = {}) {
  if (!authority || typeof authority !== 'object' || !authority.rates) {
    throw new Error('The IBJA payload has no rates object.');
  }

  const clock = istClock(now);
  const session = resolveSession({ rates: authority.rates, timestamp: authority.timestamp, now });
  const derivedPurities = [];

  const goldRows = GOLD_PURITIES.map((purity) => {
    const stems = purity === 999 ? ['ibja_gold_999', 'ibja_gold'] : [`ibja_gold_${purity}`];
    const entry = lookup(authority.rates, stems);
    const raw = entry[session] ?? entry.generic ?? null;

    return { purity, raw, stems };
  });

  const gold999Entry = goldRows[0];
  const baseGold = gold999Entry.raw ?? anyValue(lookup(authority.rates, ['ibja_gold_999', 'ibja_gold']));
  if (baseGold === null || !Number.isFinite(baseGold)) {
    throw new Error('The IBJA payload has no gold 999 rate.');
  }

  const silverEntry = lookup(authority.rates, ['ibja_silver_999', 'ibja_silver']);
  const baseSilver = silverEntry[session] ?? silverEntry.generic ?? anyValue(silverEntry);
  if (baseSilver === null || !Number.isFinite(baseSilver)) {
    throw new Error('The IBJA payload has no silver 999 rate.');
  }

  // Per-gram values become the board's ₹/10g and ₹/kg rows.
  const rates = goldRows.map(({ purity, raw }) => {
    const perGram = raw !== null ? raw : (baseGold * purity) / 999;
    if (raw === null && purity !== 999) derivedPurities.push(purity);

    const per10g = round2(perGram * 10);
    assertPlausible(`Gold ${purity} per 10 g`, per10g, GOLD_MIN, GOLD_MAX);

    return {
      id: `gold${purity}`,
      name: `Gold ${purity}`,
      // IBJA publishes one benchmark value per purity: BUY and SELL show that
      // same number instead of inventing a spread.
      buy: per10g,
      sell: per10g,
      unit: '₹/10g',
    };
  });

  const silverPerKg = round2(baseSilver * 1000);
  assertPlausible('Silver 999 per kg', silverPerKg, SILVER_MIN, SILVER_MAX);
  rates.push({
    id: 'silver999',
    name: 'Silver 999',
    buy: silverPerKg,
    sell: silverPerKg,
    unit: '₹/kg',
  });

  return {
    payload: { rateDate: clock.date, session, rates },
    meta: {
      basis: 'ibja',
      authority: authority.authority || 'ibja',
      authorityTimestamp: authority.timestamp || null,
      currency: authority.currency || null,
      unit: authority.unit || null,
      derivedPurities,
    },
  };
}

/** The date part (IST) of the authority's own timestamp, or null. */
function authorityIstDate(authority) {
  if (!authority || typeof authority.timestamp !== 'string') return null;
  const parsed = new Date(authority.timestamp);
  if (Number.isNaN(parsed.getTime())) return null;
  return istClock(parsed).date;
}

module.exports = {
  GOLD_PURITIES,
  readMetalsDevSettings,
  istClock,
  isWeekend,
  authorityUrl,
  fetchIbjaAuthority,
  buildIbjaBoard,
  authorityIstDate,
  resolveSession,
  timestampIstHour,
};
