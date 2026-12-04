'use strict';

/**
 * 3–7 day rate outlook.
 *
 * Pure: no network, no clock, no Firestore. The caller passes the published
 * boards and the international market context, and gets back a forecast whose
 * numbers are derived only from that data — the model never invents a price.
 *
 * Method (documented in docs/FORECAST.md as well):
 * - shop trend: linear regression of the last published buy rates (one per
 *   business date, latest session wins), expressed as a fraction per day;
 * - international trend: COMEX gold/silver drift plus the USD/INR drift, because
 *   an Indian bullion price moves with both the metal and the rupee;
 * - combined drift: 60% shop trend + 40% international trend when both exist,
 *   otherwise whichever one exists, clamped to ±0.5% per day;
 * - daily volatility: standard deviation of the shop's daily returns, falling
 *   back to the metal's own volatility, floored at 0.15% and capped at 2%;
 * - band: ±1.28σ√d around the projected mid (an ~80% interval), not a promise.
 *
 * If nothing has been published yet there is no rupee anchor, so the forecast
 * reports percent-only direction and says so, instead of printing a price.
 */

const HORIZON_DAYS = 7;
const MIN_SESSIONS = 3;
const MAX_DRIFT_PER_DAY = 0.005;
const Z_80 = 1.2816;
const DISCLAIMER_HI =
  'यह अनुमान बाज़ार जोखिम (market risk) पर आधारित है और भाव कभी भी बदल सकते हैं। ' +
  'KRISHNA Gold & Silver किसी भाव की गारंटी नहीं देता। ' +
  'यह निवेश सलाह नहीं है — खरीदने या बेचने से पहले बाज़ार का भाव ज़रूर जाँचें।';

const PRODUCTS = [
  { id: 'gold999', name: 'गोल्ड 999', metal: 'gold', unit: '₹/10g' },
  { id: 'silver999', name: 'सिल्वर 999', metal: 'silver', unit: '₹/kg' },
];

const SESSION_ORDER = { AM: 1, PM: 2, FULL_DAY: 3 };

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function money(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-IN');
}

function signedPercent(value, digits = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Number(value.toFixed(digits));
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

function directionOf(percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'SIDEWAYS';
  if (percent >= 0.4) return 'UP';
  if (percent <= -0.4) return 'DOWN';
  return 'SIDEWAYS';
}

function directionHi(direction) {
  if (direction === 'UP') return 'तेज़ी';
  if (direction === 'DOWN') return 'नरमी';
  return 'साइडवेज़';
}

/** One rate per business date, keeping the latest session of that date. */
function dailySeries(boards, productId) {
  const byDate = new Map();
  for (const board of Array.isArray(boards) ? boards : []) {
    if (!board || typeof board.rateDate !== 'string' || !Array.isArray(board.rates)) continue;
    const rank = SESSION_ORDER[String(board.session || '').toUpperCase()] || 0;
    const product = board.rates.find((rate) => rate && rate.id === productId);
    if (!product) continue;
    const buy = Number(product.buy);
    const sell = Number(product.sell);
    const value = Number.isFinite(buy) && buy > 0 ? buy : Number.isFinite(sell) && sell > 0 ? sell : null;
    if (value == null) continue;
    const previous = byDate.get(board.rateDate);
    if (!previous || rank >= previous.rank) {
      byDate.set(board.rateDate, { rateDate: board.rateDate, rank, value });
    }
  }
  return Array.from(byDate.values())
    .sort((a, b) => (a.rateDate < b.rateDate ? -1 : a.rateDate > b.rateDate ? 1 : 0))
    .map((entry) => ({ rateDate: entry.rateDate, value: entry.value }));
}

function driftPerDay(values) {
  if (!Array.isArray(values) || values.length < MIN_SESSIONS) return null;
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / n;
  if (!(meanY > 0)) return null;
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < n; i += 1) {
    numerator += (i - meanX) * (values[i] - meanY);
    denominator += (i - meanX) * (i - meanX);
  }
  if (denominator === 0) return null;
  return numerator / denominator / meanY;
}

function volatilityOf(values) {
  if (!Array.isArray(values) || values.length < MIN_SESSIONS) return null;
  const returns = [];
  for (let i = 1; i < values.length; i += 1) {
    if (values[i - 1] > 0) returns.push(values[i] / values[i - 1] - 1);
  }
  if (returns.length < 2) return null;
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / (returns.length - 1);
  return Math.sqrt(variance);
}

function project({ anchor, drift, vol }) {
  const days = [];
  for (let day = 1; day <= HORIZON_DAYS; day += 1) {
    const growth = Math.exp(drift * day);
    const band = Z_80 * vol * Math.sqrt(day);
    days.push({
      day,
      midPct: Number(((growth - 1) * 100).toFixed(2)),
      lowPct: Number(((growth * Math.exp(-band) - 1) * 100).toFixed(2)),
      highPct: Number(((growth * Math.exp(band) - 1) * 100).toFixed(2)),
      mid: anchor == null ? null : Math.round(anchor * growth),
      low: anchor == null ? null : Math.round(anchor * growth * Math.exp(-band)),
      high: anchor == null ? null : Math.round(anchor * growth * Math.exp(band)),
    });
  }
  return days;
}

function indicatorValue(indicator) {
  if (!indicator || typeof indicator.last !== 'number') return '—';
  if (indicator.unit === '$/oz') return `${money(indicator.last)} $/oz`;
  if (indicator.unit === '%') return `${indicator.last.toFixed(2)}%`;
  if (indicator.unit === '₹') return `₹${indicator.last.toFixed(2)}`;
  return indicator.last.toFixed(2);
}

function indicatorText(indicator) {
  if (!indicator) return null;
  const change = signedPercent(indicator.change7dPct, 2);
  if (change == null) return null;
  return `${indicator.label} ${indicatorValue(indicator)} पर है, पिछले 7 दिन में ${change}।`;
}

/**
 * Builds the forecast document body.
 *
 * @param {{boards: Array, market: Object, now?: Date}} input
 */
function buildForecast({ boards, market, now = new Date() } = {}) {
  const indicators = (market && market.indicators) || {};
  const gold = indicators.gold || null;
  const silver = indicators.silver || null;
  const dxy = indicators.dxy || null;
  const usdinr = indicators.usdinr || null;
  const yield10y = indicators.yield10y || null;

  const sources = [
    gold && 'COMEX सोना',
    silver && 'COMEX चांदी',
    dxy && 'डॉलर इंडेक्स (DXY)',
    usdinr && 'USD/INR',
    yield10y && 'अमेरिकी 10Y यील्ड',
  ].filter(Boolean);

  const metals = [];
  const reasons = [];

  for (const product of PRODUCTS) {
    const series = dailySeries(boards, product.id);
    const values = series.map((entry) => entry.value);
    const anchor = values.length > 0 ? values[values.length - 1] : null;
    const shopDrift = driftPerDay(values.slice(-10));
    const shopVol = volatilityOf(values.slice(-15));

    const metalIndicator = product.metal === 'silver' ? silver : gold;
    const metalDrift = metalIndicator && typeof metalIndicator.driftPerDay === 'number' ? metalIndicator.driftPerDay : null;
    const fxDrift = usdinr && typeof usdinr.driftPerDay === 'number' ? usdinr.driftPerDay : null;
    let intlDrift = null;
    if (metalDrift != null || fxDrift != null) intlDrift = (metalDrift || 0) + (fxDrift || 0);

    // Each input is clamped first, so one overheated market cannot drag every
    // product to the same ceiling and make gold and silver look identical.
    const shopDriftCapped = shopDrift == null ? null : clamp(shopDrift, -MAX_DRIFT_PER_DAY, MAX_DRIFT_PER_DAY);
    const intlDriftCapped = intlDrift == null ? null : clamp(intlDrift, -MAX_DRIFT_PER_DAY, MAX_DRIFT_PER_DAY);
    let drift = 0;
    if (shopDriftCapped != null && intlDriftCapped != null) drift = 0.6 * shopDriftCapped + 0.4 * intlDriftCapped;
    else if (shopDriftCapped != null) drift = shopDriftCapped;
    else if (intlDriftCapped != null) drift = intlDriftCapped;
    drift = clamp(drift, -MAX_DRIFT_PER_DAY, MAX_DRIFT_PER_DAY);

    const metalVol = metalIndicator && typeof metalIndicator.volatility === 'number' ? metalIndicator.volatility : null;
    const vol = clamp(shopVol != null ? shopVol : metalVol != null ? metalVol : 0.006, 0.0015, 0.02);

    const days = project({ anchor, drift, vol });
    const day3 = days[2];
    const day7 = days[6];

    metals.push({
      id: product.id,
      name: product.name,
      unit: product.unit,
      anchor: anchor == null ? null : Math.round(anchor),
      direction: directionOf(day7.midPct),
      change3dPct: day3.midPct,
      change7dPct: day7.midPct,
      volatilityPct: Number((vol * 100).toFixed(2)),
      days,
    });

    // Reasons: every sentence carries a number from the data above.
    if (anchor == null) {
      reasons.push(
        `${product.name} का कोई प्रकाशित भाव नहीं है, इसलिए ₹ में अनुमान नहीं दिया गया — सिर्फ़ अंतरराष्ट्रीय रुझान से प्रतिशत दिशा बताई गई है।`,
      );
    } else if (shopDrift == null) {
      reasons.push(
        `${product.name} का सिर्फ़ ${values.length} दिन का डेटा है, इसलिए स्थानीय रुझान कमज़ोर भरोसे के साथ लिया गया है (कम से कम ${MIN_SESSIONS} दिन चाहिए)।`,
      );
    } else {
      const first = values[Math.max(0, values.length - Math.min(values.length, 10))];
      const localChange = first > 0 ? (anchor / first - 1) * 100 : null;
      reasons.push(
        `${product.name} पिछले ${Math.min(values.length, 10)} दिन में ₹${money(first)} से ₹${money(anchor)} हुआ (${signedPercent(localChange)}), यही स्थानीय रुझान अनुमान में 60% वज़न रखता है।`,
      );
    }
  }

  if (gold) {
    reasons.push(
      `अंतरराष्ट्रीय बाज़ार में ${indicatorText(gold)} सोने का भाव भारत में आयातित कीमत का मुख्य आधार है।`,
    );
  }
  if (silver) {
    reasons.push(`चांदी के लिए ${indicatorText(silver)}`);
  }
  if (usdinr) {
    reasons.push(
      `${indicatorText(usdinr)} रुपया कमज़ोर होने पर सोना-चांदी भारत में महँगा होता है, मज़बूत होने पर सस्ता।`,
    );
  }
  if (dxy) {
    const change = dxy.change7dPct;
    const tone = typeof change === 'number' && change > 0.15
      ? 'डॉलर मज़बूत होने से सोने पर दबाव बनता है'
      : typeof change === 'number' && change < -0.15
        ? 'डॉलर कमज़ोर होने से सोने को सहारा मिलता है'
        : 'डॉलर में ज़्यादा हलचल नहीं है';
    reasons.push(`${indicatorText(dxy)} ${tone}।`);
  }
  if (yield10y) {
    reasons.push(
      `${indicatorText(yield10y)} अमेरिकी ब्याज दरें ऊँची रहने पर सोने में निवेश का आकर्षण कम होता है।`,
    );
  }
  if (sources.length === 0) {
    reasons.push('अंतरराष्ट्रीय बाज़ार का डेटा इस समय उपलब्ध नहीं है, इसलिए अनुमान सिर्फ़ प्रकाशित स्थानीय भाव पर आधारित है।');
  }

  const shopSessions = dailySeries(boards, 'gold999').length;
  const last7 = metals.map((metal) => {
    const sign = metal.change7dPct > 0 ? '+' : '';
    return `${metal.name} ${sign}${metal.change7dPct}%`;
  });

  const summary = metals.length > 0
    ? `अगले 7 दिन का अनुमान: ${last7.join(', ')} (80% संभावित सीमा के बीच)।`
    : 'अनुमान के लिए पर्याप्त डेटा नहीं है।';

  return {
    kind: 'rateForecast',
    schemaVersion: 1,
    horizonDays: HORIZON_DAYS,
    status: shopSessions > 0 ? 'ok' : 'no_published_rates',
    generatedAt: (now instanceof Date ? now : new Date()).toISOString(),
    anchorDate: (() => {
      const dates = dailySeries(boards, 'gold999').map((entry) => entry.rateDate);
      return dates.length > 0 ? dates[dates.length - 1] : null;
    })(),
    sessionsUsed: shopSessions,
    summary,
    metals,
    reasons,
    sources,
    market: {
      asOf: (market && market.asOf) || null,
      gold: gold && { last: gold.last, unit: gold.unit, change7dPct: gold.change7dPct },
      silver: silver && { last: silver.last, unit: silver.unit, change7dPct: silver.change7dPct },
      dxy: dxy && { last: dxy.last, change7dPct: dxy.change7dPct },
      usdinr: usdinr && { last: usdinr.last, change7dPct: usdinr.change7dPct },
      yield10y: yield10y && { last: yield10y.last, change7dPct: yield10y.change7dPct },
      errors: (market && market.errors) || [],
    },
    aiSummary: null,
    disclaimer: DISCLAIMER_HI,
  };
}

module.exports = {
  buildForecast,
  dailySeries,
  driftPerDay,
  volatilityOf,
  directionOf,
  directionHi,
  HORIZON_DAYS,
  MIN_SESSIONS,
  DISCLAIMER_HI,
};
