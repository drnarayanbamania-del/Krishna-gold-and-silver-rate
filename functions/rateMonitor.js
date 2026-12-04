'use strict';

// Read-only freshness monitor for the KRISHNA Indore rate board.
// Pure functions only — no Firebase imports — so this module runs under plain `node`.
// The monitor never writes a rate; it only reports what it found.

const { UNITS, historyDocId } = require('./rateValidation');

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

// Owner-tunable expectations (IST minutes since midnight).
// PM_START_MINUTE must match the app badge cutoff (12:00 IST in MainActivity.kt).
const AM_DEADLINE_MINUTE = 11 * 60; // first board should exist by 11:00
const PM_START_MINUTE = 12 * 60; // PM session expected from 12:00

function pad(value) {
  return String(value).padStart(2, '0');
}

/** Current Asia/Kolkata date, minute-of-day and HH:mm clock. */
function istClock(now = new Date()) {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const hours = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  return {
    date: shifted.toISOString().slice(0, 10),
    minutes: hours * 60 + minutes,
    time: `${pad(hours)}:${pad(minutes)}`,
  };
}

/** Which board should be the latest one at this time of day. */
function expectedSession(minutes) {
  return minutes >= PM_START_MINUTE ? 'PM' : 'AM';
}

function canonicalRates(rates) {
  if (!Array.isArray(rates)) return null;
  return rates
    .map((row) => {
      if (!row || typeof row !== 'object') return 'invalid-row';
      const buy = Number.isFinite(row.buy) ? row.buy.toFixed(2) : String(row.buy);
      const sell = Number.isFinite(row.sell) ? row.sell.toFixed(2) : String(row.sell);
      return `${row.id}|${row.name}|${buy}|${sell}|${row.unit}`;
    })
    .sort()
    .join('\n');
}

function sameRates(a, b) {
  const left = canonicalRates(a);
  const right = canonicalRates(b);
  return left !== null && left === right;
}

/**
 * Compares the public board and its snapshot against the clock.
 *
 * `current`  — data() of publicRates/current, or null when the document is missing
 * `snapshot` — data() of rateHistory/{rateDate}_{session}, or null
 * `now`      — injectable clock for tests
 *
 * Returns { istDate, istTime, freshness, expectedSession, issues, waiting }.
 * Each issue is { code, message, alert }; only `alert: true` issues are escalated.
 */
function evaluateBoard({ current, snapshot, now = new Date() } = {}) {
  const clock = istClock(now);
  const expected = expectedSession(clock.minutes);
  const issues = [];
  const add = (code, message, alert = true) => issues.push({ code, message, alert });

  const skeleton = {
    istDate: clock.date,
    istTime: clock.time,
    expectedSession: expected,
    issues,
    waiting: false,
  };

  if (!current) {
    // Before the morning deadline nothing is late yet; do not cry wolf.
    const waiting = clock.minutes < AM_DEADLINE_MINUTE;
    if (!waiting) {
      add('MISSING_BOARD', `No board is published for ${clock.date}; the ${expected} board is expected.`);
    }
    return { ...skeleton, freshness: 'MISSING', waiting };
  }

  const rateDate = typeof current.rateDate === 'string' ? current.rateDate.trim() : null;
  const rawSession = typeof current.session === 'string' ? current.session.trim() : '';
  const session = rawSession ? rawSession.toUpperCase() : null;
  const rates = Array.isArray(current.rates) ? current.rates : null;

  let freshness;
  if (!rateDate) {
    add('BOARD_WITHOUT_DATE', 'publicRates/current has no rateDate, so it cannot be dated.');
    freshness = 'MISSING';
  } else if (rateDate > clock.date) {
    add('FUTURE_DATED_BOARD', `Current board is dated ${rateDate}, which is after today (${clock.date}).`);
    freshness = 'STALE';
  } else if (rateDate < clock.date) {
    add(
      'STALE_BOARD',
      `Current board is ${rateDate} ${session || '(no session)'}; today is ${clock.date}.`,
    );
    freshness = 'STALE';
  } else {
    const isPmBoard = session === 'PM' || session === 'FULL_DAY';
    // A board with no session field is treated as AM, exactly like the app badge.
    if (!isPmBoard && clock.minutes >= PM_START_MINUTE) {
      add(
        'MISSING_PM_BOARD',
        `${session || 'AM'} is still the latest board for ${clock.date} and the PM session started at ${pad(
          Math.floor(PM_START_MINUTE / 60),
        )}:${pad(PM_START_MINUTE % 60)} IST.`,
      );
      freshness = 'STALE';
    } else {
      freshness = 'LIVE';
    }
  }

  if (!rates || rates.length === 0) {
    add('EMPTY_RATES', 'publicRates/current has no rate rows.');
  } else {
    const seen = new Set();
    rates.forEach((row, index) => {
      const id = row && typeof row.id === 'string' ? row.id : `rates[${index}]`;
      if (row && typeof row.id === 'string') {
        if (seen.has(row.id)) add('DUPLICATE_ID', `${id} appears more than once in publicRates/current.`);
        seen.add(row.id);
      }
      const buy = row && row.buy;
      const sell = row && row.sell;
      if (!Number.isFinite(buy) || buy <= 0 || !Number.isFinite(sell) || sell <= 0) {
        add('INVALID_PRICE', `${id} has a missing or non-positive buy/sell value.`);
      }
      if (!UNITS.includes(row && row.unit)) {
        add('INVALID_UNIT', `${id} uses an unsupported unit; expected one of ${UNITS.join(', ')}.`);
      }
    });
  }

  if (rateDate && session) {
    const docId = historyDocId(rateDate, session);
    if (!snapshot) {
      add('SNAPSHOT_MISSING', `No rateHistory/${docId} snapshot exists for the live board.`);
    } else if (!sameRates(rates, snapshot.rates)) {
      add('SNAPSHOT_MISMATCH', `rateHistory/${docId} does not match publicRates/current.`);
    }
  } else {
    add(
      'SNAPSHOT_UNVERIFIABLE',
      'Current board has no rateDate/session, so its history snapshot cannot be matched.',
      false,
    );
  }

  return { ...skeleton, freshness };
}

module.exports = {
  AM_DEADLINE_MINUTE,
  PM_START_MINUTE,
  istClock,
  expectedSession,
  sameRates,
  evaluateBoard,
};
