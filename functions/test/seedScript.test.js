'use strict';

/**
 * Tests for scripts/seedFirestore.js. They cover argument parsing and the
 * validation that runs before anything touches Firestore, plus the --dry-run
 * path end to end, so a bad rates file can never reach production.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { parseArgs, youtubeVideoId, buildVideoDoc } = require('../scripts/seedFirestore');

const SCRIPT = path.resolve(__dirname, '../scripts/seedFirestore.js');

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

function writeTemp(name, contents) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'krishna-seed-')), name);
  fs.writeFileSync(file, contents);
  return file;
}

const validRates = {
  rateDate: '2026-01-02',
  session: 'AM',
  rates: [
    { id: 'gold-24k', name: 'Gold 24K', buy: 152000, sell: 154500, unit: '₹/10g' },
    { id: 'silver', name: 'Silver', buy: 185000, sell: 189000, unit: '₹/kg' },
  ],
};

test('parseArgs reads commands, value flags and booleans', () => {
  const options = parseArgs(['rates', '--file', 'r.json', '--dry-run']);
  assert.deepEqual(options._, ['rates']);
  assert.equal(options['--file'], 'r.json');
  assert.equal(options['--dry-run'], true);
});

test('youtubeVideoId accepts watch and short links only', () => {
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=pzqooWfIhM4'), 'pzqooWfIhM4');
  assert.equal(youtubeVideoId('https://m.youtube.com/watch?v=pzqooWfIhM4&t=10s'), 'pzqooWfIhM4');
  assert.equal(youtubeVideoId('https://youtu.be/pzqooWfIhM4'), 'pzqooWfIhM4');
  assert.equal(youtubeVideoId('https://example.com/watch?v=pzqooWfIhM4'), null);
  assert.equal(youtubeVideoId('http://www.youtube.com/watch?v=pzqooWfIhM4'), null);
  assert.equal(youtubeVideoId('not a url'), null);
});

test('buildVideoDoc derives the id, thumbnail and manual pin', () => {
  const doc = buildVideoDoc({ url: 'https://www.youtube.com/watch?v=pzqooWfIhM4', title: 'टेस्ट' });
  assert.equal(doc.videoId, 'pzqooWfIhM4');
  assert.equal(doc.thumbnailUrl, 'https://img.youtube.com/vi/pzqooWfIhM4/mqdefault.jpg');
  assert.equal(doc.source, 'manual');
  assert.equal(doc.title, 'टेस्ट');
});

test('rates --dry-run validates and writes nothing', () => {
  const file = writeTemp('rates.json', JSON.stringify(validRates));
  const result = run(['rates', '--file', file, '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /publicRates\/current/);
  assert.match(result.stdout, /2026-01-02 AM/);
  assert.match(result.stdout, /dry run/);
  assert.doesNotMatch(result.stdout, /✔/);
});

test('a zero price is rejected before Firestore is touched', () => {
  const file = writeTemp('bad.json', JSON.stringify({ ...validRates, rates: [{ id: 'gold-24k', name: 'Gold 24K', buy: 0, sell: 1, unit: '₹/10g' }] }));
  const result = run(['rates', '--file', file, '--dry-run']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /greater than zero/);
});

test('a duplicate id and an unknown session are rejected', () => {
  const duplicate = writeTemp('dup.json', JSON.stringify({ ...validRates, rates: [validRates.rates[0], validRates.rates[0]] }));
  const dupResult = run(['rates', '--file', duplicate, '--dry-run']);
  assert.equal(dupResult.status, 1);
  assert.match(dupResult.stderr, /duplicated/);

  const session = writeTemp('session.json', JSON.stringify({ ...validRates, session: 'NOON' }));
  const sessionResult = run(['rates', '--file', session, '--dry-run']);
  assert.equal(sessionResult.status, 1);
  assert.match(sessionResult.stderr, /session must be one of AM, PM, FULL_DAY/);
});

test('video --dry-run prints the document without credentials', () => {
  const result = run(['video', '--url', 'https://www.youtube.com/watch?v=pzqooWfIhM4', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /appContent\/goldVideo/);
  assert.match(result.stdout, /mqdefault\.jpg/);
  assert.match(result.stdout, /dry run/);
});

test('a non-YouTube url is rejected', () => {
  const result = run(['video', '--url', 'https://example.com/watch?v=pzqooWfIhM4', '--dry-run']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /YouTube watch/);
});
