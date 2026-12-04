'use strict';

/**
 * Finds the most-watched recent gold/silver prediction video on YouTube.
 *
 * Two Data API v3 calls per run:
 *   1. search.list  — q "gold price prediction hindi", order=viewCount,
 *      publishedAfter = last N days, videoDuration=medium (skips Shorts/live),
 *      regionCode=IN. Costs 100 quota units.
 *   2. videos.list  — real view counts for those ids. Costs 1 unit.
 *
 * Selection is done here in code: a title must mention a metal *and* a
 * prediction/news intent, the video needs a real view count above a floor
 * (`YOUTUBE_MIN_VIEWS`, default 5000) and its channel must be on the owner's
 * allowlist when one is configured (`YOUTUBE_ALLOWED_CHANNELS`); Hindi titles get
 * a small boost and the highest view count wins. Nothing is invented — if no
 * video passes the filters the caller keeps whatever was already stored.
 */

const SEARCH_URL = 'https://www.googleapis.com/youtube/v3/search';
const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';

const QUERY = 'gold price prediction hindi';
const REGION = 'IN';
const LANGUAGE = 'hi';
const DEFAULT_DAYS = 7;
const MAX_RESULTS = 15;

// A video below this many real views is not shown as "today's trending pick":
// small clickbait channels upload dozens of near-identical clips and can win an
// ordered-by-views search on a quiet day. Override with YOUTUBE_MIN_VIEWS.
const DEFAULT_MIN_VIEWS = 5000;

const METAL = /gold|silver|सोना|सोने|sona|चांदी|चाँदी|chandi|bullion/i;
const INTENT = /predict|prediction|forecast|outlook|अनुमान|analysis|target|कीमत|भाव|rate today|today'?s? rate|gold rate|silver rate/i;

function isRelevant(title) {
  if (typeof title !== 'string' || title.trim() === '') return false;
  return METAL.test(title) && INTENT.test(title);
}

function isHindi(title) {
  return /[\u0900-\u097F]/.test(title || '');
}

/**
 * YouTube still for a video: the search result's own thumbnail when it is a
 * usable https URL, otherwise the deterministic i.ytimg.com pattern. The card
 * shows this image, so it must never be empty or a http:// URL.
 */
function thumbnailOf(videoId, thumbnails) {
  const order = ['medium', 'high', 'default', 'standard', 'maxres'];
  for (const size of order) {
    const url = thumbnails && thumbnails[size] && thumbnails[size].url;
    if (typeof url === 'string' && /^https:\/\//.test(url.trim())) return url.trim();
  }
  return `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`;
}

/**
 * Splits `YOUTUBE_ALLOWED_CHANNELS` (comma separated channel ids, @handles or
 * channel names) into a clean list. An empty value means "no allowlist", which
 * keeps the previous behaviour; the minimum-views filter still applies.
 */
function parseChannelAllowlist(value) {
  const raw = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const clean = String(entry == null ? '' : entry).trim().replace(/^@/, '').trim();
    const key = clean.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function normaliseChannel(value) {
  return String(value == null ? '' : value)
    .replace(/^@/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Channel allowlist check. `channelId` (UC…) or `channelTitle` may match an
 * entry; comparison ignores case, a leading @ and extra spaces. An empty
 * allowlist lets every channel through.
 */
function isAllowedChannel(video, allowedChannels = []) {
  if (!Array.isArray(allowedChannels) || allowedChannels.length === 0) return true;
  const names = [video && video.channelId, video && video.channelTitle]
    .map(normaliseChannel)
    .filter(Boolean);
  return allowedChannels.some((entry) => names.includes(normaliseChannel(entry)));
}

/**
 * Message for the refresh log when no channel allowlist is configured, so it is
 * obvious that only the view floor is guarding against spam. Null when channels
 * are allowlisted (nothing to warn about).
 */
function youtubeGuardWarning({ minViews = DEFAULT_MIN_VIEWS, allowedChannels = [] } = {}) {
  const allowlist = parseChannelAllowlist(allowedChannels);
  if (allowlist.length > 0) return null;
  const floor = Number(minViews) > 0 ? Number(minViews) : 0;
  return (
    'YOUTUBE_ALLOWED_CHANNELS is not set — the spam guard is only the ' +
    `${floor}-view floor, so any channel above it can still be picked.`
  );
}

/**
 * Picks the best candidate from search items + a stats map.
 * Pure, so it can be tested without the network.
 *
 * `minViews` drops videos without enough real views (an unknown count is 0 and
 * is dropped too) and `allowedChannels` keeps only channels the owner trusts.
 */
function pickBestVideo(items, statsById = {}, { minViews = 0, allowedChannels = [] } = {}) {
  const seen = new Set();
  const candidates = [];
  const floor = Number.isFinite(Number(minViews)) && Number(minViews) > 0 ? Number(minViews) : 0;
  const allowlist = parseChannelAllowlist(allowedChannels);

  for (const item of Array.isArray(items) ? items : []) {
    const videoId = item && item.id && item.id.videoId;
    const snippet = (item && item.snippet) || {};
    const title = typeof snippet.title === 'string' ? snippet.title.trim() : '';
    if (!videoId || seen.has(videoId) || !isRelevant(title)) continue;
    seen.add(videoId);

    const stats = statsById[videoId] || {};
    const viewCount = Number(stats.viewCount);
    const views = Number.isFinite(viewCount) && viewCount > 0 ? viewCount : 0;

    const video = {
      videoId,
      title,
      channelId: typeof snippet.channelId === 'string' ? snippet.channelId : null,
      channelTitle: typeof snippet.channelTitle === 'string' ? snippet.channelTitle : null,
      publishedAt: typeof snippet.publishedAt === 'string' ? snippet.publishedAt : null,
      viewCount: views,
      thumbnailUrl: thumbnailOf(videoId, snippet.thumbnails),
      hindi: isHindi(title),
    };

    if (!isAllowedChannel(video, allowlist)) continue;
    if (views < floor) continue;

    candidates.push(video);
  }

  if (candidates.length === 0) return null;

  const score = (video) => video.viewCount * (video.hindi ? 1.4 : 1);
  candidates.sort((a, b) => {
    const difference = score(b) - score(a);
    if (difference !== 0) return difference;
    return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
  });

  return candidates[0];
}

async function getJson(url, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (fetchImpl || fetch)(url, { signal: controller.signal });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const message = body && body.error && body.error.message ? body.error.message : `HTTP ${response.status}`;
      throw new Error(message);
    }
    return body || {};
  } finally {
    clearTimeout(timer);
  }
}

/** Never throws: a missing key, quota error or empty result is reported instead. */
async function findTrendingGoldVideo({
  apiKey,
  fetchImpl,
  timeoutMs = 10000,
  publishedWithinDays = DEFAULT_DAYS,
  minViews = DEFAULT_MIN_VIEWS,
  allowedChannels = [],
  now = new Date(),
} = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key) return { ok: false, skipped: true, error: 'YOUTUBE_API_KEY is not set.' };

  const publishedAfter = new Date(now.getTime() - publishedWithinDays * 24 * 60 * 60 * 1000).toISOString();
  const request = fetchImpl || fetch;

  try {
    const searchUrl = new URL(SEARCH_URL);
    searchUrl.searchParams.set('part', 'snippet');
    searchUrl.searchParams.set('type', 'video');
    searchUrl.searchParams.set('q', QUERY);
    searchUrl.searchParams.set('order', 'viewCount');
    searchUrl.searchParams.set('maxResults', String(MAX_RESULTS));
    searchUrl.searchParams.set('publishedAfter', publishedAfter);
    searchUrl.searchParams.set('videoDuration', 'medium');
    searchUrl.searchParams.set('regionCode', REGION);
    searchUrl.searchParams.set('relevanceLanguage', LANGUAGE);
    searchUrl.searchParams.set('key', key);

    const search = await getJson(searchUrl.toString(), timeoutMs, request).catch((error) => {
      throw new Error(`search failed: ${error.message}`);
    });
    const items = Array.isArray(search.items) ? search.items : [];
    if (items.length === 0) return { ok: false, error: 'No recent videos for the query.' };

    const ids = items
      .map((item) => item && item.id && item.id.videoId)
      .filter((id) => typeof id === 'string' && id.length > 0)
      .slice(0, 20);

    const statsById = {};
    if (ids.length > 0) {
      const videosUrl = new URL(VIDEOS_URL);
      videosUrl.searchParams.set('part', 'statistics');
      videosUrl.searchParams.set('id', ids.join(','));
      videosUrl.searchParams.set('key', key);
      const stats = await getJson(videosUrl.toString(), timeoutMs, request).catch(() => null);
      for (const video of (stats && stats.items) || []) {
        if (video && video.id) statsById[video.id] = video.statistics || {};
      }
    }

    const best = pickBestVideo(items, statsById, { minViews, allowedChannels });
    if (!best) {
      const allowlist = parseChannelAllowlist(allowedChannels);
      const floor = Number(minViews) > 0 ? `${Number(minViews)}` : '0';
      return {
        ok: false,
        error:
          'No gold/silver prediction video in the results passed the filters ' +
          `(min ${floor} views, allowlist ${allowlist.length ? `${allowlist.length} channel(s)` : 'off'}).`,
      };
    }

    return {
      ok: true,
      query: QUERY,
      publishedAfter,
      competitors: items.length,
      minViews: Number(minViews) > 0 ? Number(minViews) : 0,
      allowedChannels: parseChannelAllowlist(allowedChannels),
      video: {
        ...best,
        url: `https://www.youtube.com/watch?v=${best.videoId}`,
      },
    };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

module.exports = {
  findTrendingGoldVideo,
  pickBestVideo,
  isRelevant,
  thumbnailOf,
  parseChannelAllowlist,
  isAllowedChannel,
  youtubeGuardWarning,
  QUERY,
  MAX_RESULTS,
  DEFAULT_DAYS,
  DEFAULT_MIN_VIEWS,
};
