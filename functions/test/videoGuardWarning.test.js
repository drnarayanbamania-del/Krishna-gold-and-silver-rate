'use strict';

/**
 * Tests for the warning `refreshGoldVideo` logs when no channel allowlist is
 * configured, so a run makes it obvious that only the view floor is guarding
 * against spam. Run with `npm test` inside `functions/`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { youtubeGuardWarning, DEFAULT_MIN_VIEWS } = require('../youtubeTrending');

test('warns when no allowlist is configured', () => {
  const warning = youtubeGuardWarning({ minViews: 5000, allowedChannels: [] });
  assert.equal(typeof warning, 'string');
  assert.match(warning, /YOUTUBE_ALLOWED_CHANNELS is not set/);
  assert.match(warning, /5000-view floor/);
  assert.match(warning, /any channel above it can still be picked/);
});

test('the warning reports the default and a zero floor correctly', () => {
  assert.match(youtubeGuardWarning({ allowedChannels: [] }), new RegExp(`${DEFAULT_MIN_VIEWS}-view floor`));
  assert.match(youtubeGuardWarning({ minViews: 0, allowedChannels: [] }), /0-view floor/);
  assert.equal(typeof youtubeGuardWarning({ minViews: 5000 }), 'string', 'an undefined allowlist warns too');
});

test('no warning when channels are allowlisted', () => {
  assert.equal(youtubeGuardWarning({ minViews: 5000, allowedChannels: ['Trusted Bullion'] }), null);
  assert.equal(youtubeGuardWarning({ minViews: 5000, allowedChannels: ['@News18 MP'] }), null);
  assert.equal(youtubeGuardWarning({ minViews: 5000, allowedChannels: ['UCxxxxxxxx'] }), null);
});

test('an allowlist of blanks still warns', () => {
  assert.equal(typeof youtubeGuardWarning({ minViews: 5000, allowedChannels: [' ', '@', '', null] }), 'string');
});
