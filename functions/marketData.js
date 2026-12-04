'use strict';

/**
 * Real international market context for the rate forecast.
 *
 * Source: Yahoo Finance's public chart endpoint (no API key). It gives daily
 * closes for COMEX gold (GC=F), COMEX silver (SI=F), the US dollar index
 * (DX-Y.NYB), USD/INR and the US 10-year yield (^TNX), which are the inputs the
 * forecast explains in Hindi. Nothing here is invented: a symbol that fails is
 * reported as null and the caller simply leaves that factor out.
 */

const CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';

const SYMBOLS = {
  gold: { symbol: 'GC=F', label: 'COMEX सोना (GC=F)', unit: '$/oz' },
  silver: { symbol: 'SI=F', label: 'COMEX चांदी (SI=F)', unit: '$/oz' },
  dxy: { symbol: 'DX-Y.NYB', label: 'डॉलर इंडेक्स (DXY)', unit: 'index' },
  usdinr: { symbol: 'USDINR=X', label: 'USD/INR', unit: '₹' },
  yield10y: { symbol: '^TNX', label: 'अमेरिकी 10Y यील्ड', unit: '%' },
};

const RANGE = '1mo';
const INTERVAL = '1d';

/** Linear regression slope per step, as a fraction of the mean level. */
function driftPerStep(values) {
  if (!values || values.length < 3) return null;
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

/** Standard deviation of step-to-step returns, as a fraction. */
function volatility(values) {
  if (!values || values.length < 3) return null;
  const returns = [];
  for (let i = 1; i < values.length; i += 1) {
    if (values[i - 1] > 0) returns.push(values[i] / values[i - 1] - 1);
  }
  if (returns.length < 2) return null;
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / (returns.length - 1);
  return Math.sqrt(variance);
}

function percentChange(from, to) {
  if (!(from > 0) || !(to > 0)) return null;
  return (to / from - 1) * 100;
}

/** Keeps the last `count` usable closes (Yahoo pads holidays with nulls). */
function cleanCloses(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((value) => typeof value === 'number' && Number.isFinite(value) && value > 0);
}

async function fetchSeries(entry, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${CHART_URL}${encodeURIComponent(entry.symbol)}?range=${RANGE}&interval=${INTERVAL}`;
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (KRISHNA rate forecast)' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    const result = json && json.chart && Array.isArray(json.chart.result) ? json.chart.result[0] : null;
    if (!result) throw new Error('empty chart result');
    const closes = cleanCloses(result.indicators && result.indicators.quote && result.indicators.quote[0]
      ? result.indicators.quote[0].close
      : null);
    if (closes.length < 2) throw new Error('not enough closes');

    const last = closes[closes.length - 1];
    const prev = closes.length >= 2 ? closes[closes.length - 2] : null;
    const weekAgo = closes.length >= 8 ? closes[closes.length - 8] : null;

    return {
      symbol: entry.symbol,
      label: entry.label,
      unit: entry.unit,
      last,
      prev,
      change1dPct: prev == null ? null : percentChange(prev, last),
      change7dPct: weekAgo == null ? null : percentChange(weekAgo, last),
      driftPerDay: driftPerStep(closes.slice(-10)),
      volatility: volatility(closes.slice(-15)),
      observations: closes.length,
      series: closes.slice(-15),
    };
  } catch (error) {
    return { symbol: entry.symbol, label: entry.label, unit: entry.unit, error: String((error && error.message) || error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches every international factor in parallel. Never throws: failures are
 * returned in `errors` and the affected indicator is `null`.
 */
async function fetchMarketContext({ timeoutMs = 8000 } = {}) {
  const keys = Object.keys(SYMBOLS);
  const results = await Promise.all(keys.map((key) => fetchSeries(SYMBOLS[key], timeoutMs)));

  const indicators = {};
  const errors = [];
  keys.forEach((key, index) => {
    const value = results[index];
    if (value && !value.error) indicators[key] = value;
    else {
      indicators[key] = null;
      errors.push(`${SYMBOLS[key].symbol}: ${(value && value.error) || 'unavailable'}`);
    }
  });

  return { asOf: new Date().toISOString(), indicators, errors };
}

module.exports = { fetchMarketContext, driftPerStep, volatility, percentChange, SYMBOLS };
