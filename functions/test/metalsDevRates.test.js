'use strict';

/**
 * Tests for metalsDevRates.js — the IBJA feed parser and board builder.
 *
 * No network: every payload below is a hand-written stand-in for the metals.dev
 * `authority=ibja` response, so the rules (units, session, purity derivation,
 * plausibility guard) are checked without spending the free quota.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  readMetalsDevSettings,
  istClock,
  isWeekend,
  authorityUrl,
  buildIbjaBoard,
  authorityIstDate,
} = require('../metalsDevRates');

/** 12:45 IST on Friday 4 Dec 2026. */
const AM_RUN = new Date('2026-12-04T07:15:00.000Z');
/** 18:45 IST on the same day. */
const PM_RUN = new Date('2026-12-04T13:15:00.000Z');

function authority(rates, timestamp = '2026-12-04T06:35:00.000Z') {
  return { status: 'success', authority: 'ibja', currency: 'INR', unit: 'g', timestamp, rates };
}

test('readMetalsDevSettings: defaults and overrides', () => {
  const defaults = readMetalsDevSettings({});
  assert.equal(defaults.apiKey, '');
  assert.equal(defaults.baseUrl, 'https://api.metals.dev');
  assert.equal(defaults.currency, 'INR');
  assert.equal(defaults.unit, 'g');

  const custom = readMetalsDevSettings({
    METALS_DEV_API_KEY: ' key ',
    METALS_DEV_BASE_URL: 'http://127.0.0.1:8787/',
    METALS_DEV_CURRENCY: 'inr',
    METALS_DEV_UNIT: 'g',
  });
  assert.equal(custom.apiKey, 'key');
  assert.equal(custom.baseUrl, 'http://127.0.0.1:8787');
  assert.equal(custom.currency, 'INR');
});

test('authorityUrl: asks for IBJA in the configured currency and unit', () => {
  const url = new URL(
    authorityUrl({ baseUrl: 'https://api.metals.dev', apiKey: 'k', currency: 'INR', unit: 'g' }),
  );
  assert.equal(url.origin + url.pathname, 'https://api.metals.dev/v1/metal/authority');
  assert.equal(url.searchParams.get('authority'), 'ibja');
  assert.equal(url.searchParams.get('currency'), 'INR');
  assert.equal(url.searchParams.get('unit'), 'g');
  assert.equal(url.searchParams.get('api_key'), 'k');
});

test('istClock / isWeekend: IST, not the runner timezone', () => {
  // 18:45 UTC is already the next day in IST.
  assert.equal(istClock(new Date('2026-12-04T18:45:00.000Z')).date, '2026-12-05');
  assert.equal(isWeekend(new Date('2026-12-05T07:15:00.000Z')), true); // Saturday
  assert.equal(isWeekend(AM_RUN), false); // Friday
});

test('buildIbjaBoard: generic payload becomes ₹/10g and ₹/kg rows', () => {
  // metals.dev is asked for INR per gram; gold ~₹12,900/g, silver ~₹155/g.
  const { payload, meta } = buildIbjaBoard({
    authority: authority({ ibja_gold: 12900, ibja_silver: 155, ibja_platinum: 4700 }),
    now: AM_RUN,
  });

  assert.equal(payload.rateDate, '2026-12-04');
  assert.equal(payload.session, 'AM');
  assert.deepEqual(
    payload.rates.map((rate) => rate.id),
    ['gold999', 'gold995', 'gold916', 'gold750', 'gold585', 'silver999'],
  );

  const gold999 = payload.rates[0];
  assert.equal(gold999.buy, 129000);
  assert.equal(gold999.sell, 129000);
  assert.equal(gold999.unit, '₹/10g');

  // 995 is derived from the 999 value by the purity ratio.
  assert.equal(payload.rates[1].buy, Math.round(129000 * (995 / 999) * 100) / 100);
  assert.deepEqual(meta.derivedPurities, [995, 916, 750, 585]);

  const silver = payload.rates[5];
  assert.equal(silver.unit, '₹/kg');
  assert.equal(silver.buy, 155000);
  assert.equal(meta.basis, 'ibja');
});

test('buildIbjaBoard: per-purity session keys are used when the feed has them', () => {
  const { payload, meta } = buildIbjaBoard({
    authority: authority(
      {
        ibja_gold_999_am: 12900,
        ibja_gold_999_pm: 12950,
        ibja_gold_916_am: 11830,
        ibja_gold_916_pm: 11875,
        ibja_silver_999_am: 155,
        ibja_silver_999_pm: 156,
      },
      '2026-12-04T12:35:00.000Z',
    ),
    now: PM_RUN,
  });

  // PM values are used at 18:45 IST, and the feed's own 916 is not re-derived.
  assert.equal(payload.session, 'PM');
  assert.equal(payload.rates[0].buy, 129500);
  assert.equal(payload.rates[2].buy, 118750);
  assert.equal(payload.rates[5].buy, 156000);
  assert.deepEqual(meta.derivedPurities, [995, 750, 585]);
});

test('buildIbjaBoard: refuses values that look like the wrong unit or currency', () => {
  // A per-ounce or per-gram-in-USD style number is off by a factor of ten or
  // more after conversion; ₹500/g (₹5,000 per 10 g) is below any real board.
  assert.throws(
    () => buildIbjaBoard({ authority: authority({ ibja_gold: 500, ibja_silver: 155 }), now: AM_RUN }),
    /plausible/,
  );
});

test('buildIbjaBoard: missing gold or silver is an error, never a zero row', () => {
  assert.throws(
    () => buildIbjaBoard({ authority: authority({ ibja_silver: 155 }), now: AM_RUN }),
    /no gold 999 rate/,
  );
  assert.throws(
    () => buildIbjaBoard({ authority: authority({ ibja_gold: 12900 }), now: AM_RUN }),
    /no silver 999 rate/,
  );
});

test('authorityIstDate: the feed timestamp in IST, or null when unusable', () => {
  assert.equal(authorityIstDate(authority({ ibja_gold: 12900 })), '2026-12-04');
  // 18:45 UTC is the next IST day, which is what the holiday guard must see.
  assert.equal(
    authorityIstDate({ timestamp: '2026-12-04T18:45:00.000Z' }),
    '2026-12-05',
  );
  assert.equal(authorityIstDate({ timestamp: 'not a date' }), null);
  assert.equal(authorityIstDate({}), null);
});
