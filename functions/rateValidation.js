'use strict';

// Pure validation helpers for the KRISHNA Indore rate publisher.
// No Firebase imports, so this module is testable with plain `node`.

const SESSIONS = Object.freeze(['AM', 'PM', 'FULL_DAY']);
const SESSION_ORDER = Object.freeze({ AM: 0, PM: 1, FULL_DAY: 2 });
const UNITS = Object.freeze(['₹/10g', '₹/kg']);
const MAX_RATES = 20;
const MAX_PRICE = 10000000;
const MAX_NAME = 60;
const RATE_ID = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

class ValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ValidationError';
    this.code = code;
  }
}

function invalid(message) {
  return new ValidationError('invalid-argument', message);
}

/** Today's date in Asia/Kolkata as YYYY-MM-DD. */
function todayInIst(now = new Date()) {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Accepts only a real calendar date in YYYY-MM-DD form, never in the future (IST). */
function normalizeDate(value, now = new Date()) {
  if (typeof value !== 'string') throw invalid('rateDate must be a string in YYYY-MM-DD format.');

  const match = DATE_PATTERN.exec(value.trim());
  if (!match) throw invalid('rateDate must be in YYYY-MM-DD format.');

  const [, year, month, day] = match;
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() !== Number(month) - 1 ||
    parsed.getUTCDate() !== Number(day)
  ) {
    throw invalid(`rateDate ${value} is not a real calendar date.`);
  }

  if (value > todayInIst(now)) throw invalid(`rateDate ${value} is in the future.`);

  return value;
}

function normalizeSession(value) {
  if (typeof value !== 'string') throw invalid(`session must be one of ${SESSIONS.join(', ')}.`);
  const session = value.trim().toUpperCase();
  if (!SESSIONS.includes(session)) throw invalid(`session must be one of ${SESSIONS.join(', ')}.`);
  return session;
}

function normalizePrice(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalid(`${field} must be a finite number.`);
  }
  if (value <= 0) throw invalid(`${field} must be greater than zero; publish no row instead of a zero price.`);
  if (value > MAX_PRICE) throw invalid(`${field} exceeds the plausible maximum of ${MAX_PRICE}.`);
  // EPSILON guards the classic float case: Math.round(1.005 * 100) yields 100.49…, i.e. 1.00.
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Validates and normalises the rate rows the Android app consumes. */
function normalizeRates(input) {
  if (!Array.isArray(input)) throw invalid('rates must be an array.');
  if (input.length === 0) throw invalid('rates must contain at least one row.');
  if (input.length > MAX_RATES) throw invalid(`rates may contain at most ${MAX_RATES} rows.`);

  const seen = new Set();
  return input.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw invalid(`rates[${index}] must be an object.`);
    }

    const id = typeof row.id === 'string' ? row.id.trim() : '';
    if (!RATE_ID.test(id)) {
      throw invalid(`rates[${index}].id must match ${RATE_ID} (lowercase letters, digits, _ or -, 2-32 chars).`);
    }
    if (seen.has(id)) throw invalid(`rates[${index}].id "${id}" is duplicated.`);
    seen.add(id);

    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!name || name.length > MAX_NAME) {
      throw invalid(`rates[${index}].name must be 1-${MAX_NAME} characters.`);
    }

    const unit = typeof row.unit === 'string' ? row.unit.trim() : '';
    if (!UNITS.includes(unit)) throw invalid(`rates[${index}].unit must be one of ${UNITS.join(', ')}.`);

    return {
      id,
      name,
      buy: normalizePrice(row.buy, `rates[${index}].buy`),
      sell: normalizePrice(row.sell, `rates[${index}].sell`),
      unit,
    };
  });
}

/** Immutable snapshot id shared by rateHistory and the audit trail. */
function historyDocId(rateDate, session) {
  return `${rateDate}_${session}`;
}

/**
 * Orders two boards by business date, then session (AM < PM < FULL_DAY).
 * Returns -1 when `incoming` is older than `current`, 1 when newer, 0 when identical.
 */
function compareBoards(incoming, current) {
  if (!current || typeof current.rateDate !== 'string') return 1;
  if (incoming.rateDate !== current.rateDate) {
    return incoming.rateDate < current.rateDate ? -1 : 1;
  }
  const incomingRank = SESSION_ORDER[incoming.session];
  const currentRank = SESSION_ORDER[current.session];
  if (incomingRank === undefined || currentRank === undefined) return 1;
  if (incomingRank === currentRank) return 0;
  return incomingRank < currentRank ? -1 : 1;
}

/** Full payload validation for the publishRates callable. */
function validatePublishRequest(data, now = new Date()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw invalid('Request payload must be an object.');
  }

  const rateDate = normalizeDate(data.rateDate, now);
  const session = normalizeSession(data.session);
  const rates = normalizeRates(data.rates);

  return { rateDate, session, rates, docId: historyDocId(rateDate, session) };
}

module.exports = {
  SESSIONS,
  UNITS,
  MAX_RATES,
  ValidationError,
  todayInIst,
  normalizeDate,
  normalizeSession,
  normalizeRates,
  historyDocId,
  compareBoards,
  validatePublishRequest,
};
