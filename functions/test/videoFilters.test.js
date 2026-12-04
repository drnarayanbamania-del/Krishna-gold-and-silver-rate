'use strict';

/**
 * Filter tests for the daily trending gold/silver prediction video picker:
 * the metal+prediction title rule, the minimum-views floor and the channel
 * allowlist (`YOUTUBE_ALLOWED_CHANNELS`). Pure functions, no network.
 *
 * Run with `npm test` inside `functions/`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  pickBestVideo,
  parseChannelAllowlist,
  isAllowedChannel,
  findTrendingGoldVideo,
} = require('../youtubeTrending');

function item(id, title, channelTitle, channelId) {
  return {
    id: { videoId: id },
    snippet: {
      title,
      channelTitle,
      channelId,
      publishedAt: '2026-12-01T00:00:00Z',
      thumbnails: { medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } },
    },
  };
}

const views = {
  spam1: { viewCount: '120' },
  good: { viewCount: '45000' },
  mid: { viewCount: '9000' },
};

const items = [
  item('spam1', 'Gold price prediction Hindi aaj', 'Spam Channel', 'UCspam'),
  item('mid', 'Silver rate prediction today', 'Mid Channel', 'UCmid'),
  item('good', 'सोना भाव prediction Hindi', 'Good Channel', 'UCgood'),
];

test('minimum views drops a video below the floor', () => {
  assert.equal(pickBestVideo(items, views, { minViews: 5000 }).videoId, 'good');
  assert.equal(
    pickBestVideo(items, { ...views, good: undefined }, { minViews: 5000 }).videoId,
    'mid',
    'the 9000-view video survives a 5000 floor',
  );
});

test('minimum views above every candidate returns null', () => {
  assert.equal(pickBestVideo(items, views, { minViews: 10000 }).videoId, 'good');
  assert.equal(pickBestVideo(items, views, { minViews: 999999 }), null);
});

test('an unknown view count is dropped when a floor is set, kept when it is 0', () => {
  const unknown = [item('noviews', 'Gold price prediction Hindi', 'New Channel', 'UCnew')];
  assert.equal(pickBestVideo(unknown, {}, { minViews: 1 }), null);
  assert.equal(pickBestVideo(unknown, {}, { minViews: 0 }).videoId, 'noviews');
});

const allowItems = [
  item('spam2', 'Gold price prediction Hindi', 'Clickbait Gold', 'UCclick'),
  item('trusted', 'Gold rate prediction Hindi', 'Trusted Bullion', 'UCtrust'),
];
const allowViews = { spam2: { viewCount: '900000' }, trusted: { viewCount: '30000' } };

test('channel allowlist keeps the trusted channel ahead of a bigger spam video', () => {
  assert.equal(
    pickBestVideo(allowItems, allowViews, { minViews: 0, allowedChannels: ['trusted bullion'] }).videoId,
    'trusted',
    'matched by channel name, case-insensitively',
  );
  assert.equal(
    pickBestVideo(allowItems, allowViews, { minViews: 0, allowedChannels: ['@Trusted Bullion'] }).videoId,
    'trusted',
    'matched by @handle',
  );
  assert.equal(
    pickBestVideo(allowItems, allowViews, { minViews: 0, allowedChannels: ['uctrust'] }).videoId,
    'trusted',
    'matched by channel id',
  );
});

test('channel allowlist with no match returns null, empty allowlist allows everyone', () => {
  assert.equal(
    pickBestVideo(allowItems, allowViews, { minViews: 0, allowedChannels: ['Some Other Channel'] }),
    null,
  );
  assert.equal(pickBestVideo(allowItems, allowViews, { minViews: 0, allowedChannels: [] }).videoId, 'spam2');
});

test('parseChannelAllowlist trims, drops @, dedupes and accepts arrays', () => {
  assert.deepEqual(parseChannelAllowlist(' @Gold TV , gold tv,,News18 MP '), ['Gold TV', 'News18 MP']);
  assert.deepEqual(parseChannelAllowlist(['UC1', ' uc1 ']), ['UC1']);
  assert.deepEqual(parseChannelAllowlist(undefined), []);
});

test('isAllowedChannel normalises case and spaces', () => {
  assert.equal(isAllowedChannel({ channelTitle: '  GOLD   TV ' }, ['gold tv']), true);
  assert.equal(isAllowedChannel({ channelTitle: 'any' }, []), true);
  assert.equal(isAllowedChannel({ channelTitle: 'spam' }, ['gold tv']), false);
});

/** Fake YouTube Data API: two search hits with real view counts. */
function fakeFetch(url) {
  const body = String(url).includes('/videos')
    ? {
        items: [
          { id: 'spamVideo', statistics: { viewCount: '900000' } },
          { id: 'trustedVideo', statistics: { viewCount: '40000' } },
        ],
      }
    : {
        items: [
          item('spamVideo', 'Gold price prediction Hindi', 'Clickbait Gold', 'UCclick'),
          item('trustedVideo', 'Gold rate prediction Hindi', 'Trusted Bullion', 'UCtrust'),
        ],
      };
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

test('findTrendingGoldVideo applies the allowlist and the floor', async () => {
  const filtered = await findTrendingGoldVideo({
    apiKey: 'test-key',
    fetchImpl: fakeFetch,
    minViews: 5000,
    allowedChannels: ['Trusted Bullion'],
  });
  assert.equal(filtered.video.videoId, 'trustedVideo');
  assert.equal(filtered.minViews, 5000);
  assert.deepEqual(filtered.allowedChannels, ['Trusted Bullion']);
});

test('findTrendingGoldVideo refuses when nothing passes and names the filters', async () => {
  const blocked = await findTrendingGoldVideo({
    apiKey: 'test-key',
    fetchImpl: fakeFetch,
    minViews: 5000,
    allowedChannels: ['Nobody'],
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /min 5000 views, allowlist 1 channel/);
});

test('findTrendingGoldVideo keeps working without an allowlist', async () => {
  const open = await findTrendingGoldVideo({ apiKey: 'test-key', fetchImpl: fakeFetch, minViews: 5000 });
  assert.equal(open.video.videoId, 'spamVideo');
  assert.deepEqual(open.allowedChannels, []);
});
