'use strict';

/**
 * Optional AI commentary for the forecast.
 *
 * The numbers always come from forecast.js. This module only asks a model to
 * explain the already-computed facts in simple Hindi, and it is skipped
 * entirely when no key is configured — the deterministic Hindi reasons remain,
 * so the feature never depends on a paid API and never invents a price.
 *
 * Configuration (functions/.env, never committed):
 *   AI_API_KEY  = <key>
 *   AI_BASE_URL = <OpenAI-compatible base, e.g. https://freebuff.com/api/v1/paid>
 *   AI_MODEL    = <model id>
 */

const SYSTEM_PROMPT = [
  'आप भारतीय सर्राफा बाज़ार के विश्लेषक हैं।',
  'आपको पहले से गणना किए गए आँकड़े दिए जाएँगे।',
  'केवल उन्हीं आँकड़ों का उपयोग करें; कोई नया मूल्य, प्रतिशत, तारीख़ या समाचार न गढ़ें।',
  'सरल हिंदी में 3 से 4 छोटे बिंदु लिखें कि अगले 3–7 दिन में भाव क्यों ऊपर या नीचे जा सकता है।',
  'हर बिंदु में कारण स्पष्ट हो। कोई निवेश सलाह या गारंटी न दें।',
  'उत्तर सिर्फ़ JSON हो: {"bullets": ["...", "..."]}',
].join(' ');

function readAiConfig(env = process.env) {
  const apiKey = env.AI_API_KEY || env.OPENAI_API_KEY || '';
  const baseUrl = (env.AI_BASE_URL || '').replace(/\/+$/, '');
  const model = env.AI_MODEL || '';
  if (!apiKey || !baseUrl || !model) return null;
  return { apiKey, baseUrl, model };
}

function factsForPrompt(forecast, market) {
  const metals = (forecast.metals || []).map((metal) => ({
    name: metal.name,
    unit: metal.unit,
    anchor: metal.anchor,
    direction: metal.direction,
    change3dPct: metal.change3dPct,
    change7dPct: metal.change7dPct,
    range7d: metal.days && metal.days[6] ? { low: metal.days[6].low, high: metal.days[6].high } : null,
  }));
  return JSON.stringify(
    {
      horizonDays: forecast.horizonDays,
      anchorDate: forecast.anchorDate,
      sessionsUsed: forecast.sessionsUsed,
      metals,
      reasons: forecast.reasons,
      international: forecast.market,
      availableErrors: (market && market.errors) || [],
    },
    null,
    2,
  );
}

function parseBullets(content) {
  if (typeof content !== 'string' || content.trim() === '') return null;
  const text = content.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    const parsed = JSON.parse(text);
    if (parsed && Array.isArray(parsed.bullets)) {
      const bullets = parsed.bullets.filter((item) => typeof item === 'string').map((item) => item.trim()).filter(Boolean);
      if (bullets.length > 0) return bullets.slice(0, 4);
    }
  } catch (_) {
    // fall through to line parsing
  }
  const bullets = text
    .split('\n')
    .map((line) => line.replace(/^[-•*\d.\s]+/, '').trim())
    .filter((line) => line.length > 0);
  return bullets.length > 0 ? bullets.slice(0, 4) : null;
}

/** Never throws: a failed AI call just means no AI commentary this run. */
async function writeAiNarrative({ config, forecast, market, timeoutMs = 15000 }) {
  if (!config) return { ok: false, skipped: true, error: 'AI commentary is not configured.' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: 500,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: factsForPrompt(forecast, market) },
        ],
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return { ok: false, error: `HTTP ${response.status}${body ? `: ${body.slice(0, 160)}` : ''}` };
    }
    const json = await response.json();
    const content = json && json.choices && json.choices[0] && json.choices[0].message
      ? json.choices[0].message.content
      : null;
    const bullets = parseBullets(content);
    if (!bullets) return { ok: false, error: 'AI response had no usable bullets.' };
    return { ok: true, bullets, model: config.model };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { readAiConfig, writeAiNarrative, parseBullets, SYSTEM_PROMPT };
