import express from 'express';
import crypto from 'node:crypto';

const {
  PORT = 3000,
  DISCORD_WEBHOOK,
  PUBLIC_URL = `http://localhost:${PORT}`,
  RATE_LIMIT_MAX = 15,
  RATE_LIMIT_WINDOW_MS = 60_000,
} = process.env;

if (!DISCORD_WEBHOOK) {
  console.error('Missing DISCORD_WEBHOOK env var');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));

// Trust proxy so req.ip reflects X-Forwarded-For.
// Only safe if you sit behind a proxy (Cloudflare, nginx, Railway, Render...).
// If directly exposed, an attacker can spoof the header.
app.set('trust proxy', true);

// ---------- helpers ----------

const PRIVATE_RANGES = [
  /^10\./, /^127\./, /^169\.254\./, /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^::1$/, /^fc/, /^fd/, /^fe80:/i,
];

const isPrivate = (ip) => !ip || PRIVATE_RANGES.some((r) => r.test(ip));

const clip = (v, n = 1000) => {
  if (v === undefined || v === null) return '—';
  const s = String(v);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

// Escape Discord markdown so a weird UA/referer can't break the embed
const esc = (v) => clip(v).replace(/([\\`*_~|>])/g, '\\$1');

function clientIp(req) {
  const ip =
    req.headers['cf-connecting-ip'] ||
    req.headers['x-real-ip'] ||
    req.ip ||
    req.socket.remoteAddress ||
    '';
  return ip.replace(/^::ffff:/, '');
}

function parseUa(ua = '') {
  const browser =
    /Edg\//.test(ua) ? 'Edge' :
    /OPR\/|Opera/.test(ua) ? 'Opera' :
    /Firefox\//.test(ua) ? 'Firefox' :
    /Chrome\//.test(ua) ? 'Chrome' :
    /Safari\//.test(ua) ? 'Safari' :
    /curl|Wget|python-requests|axios|node-fetch/i.test(ua) ? 'CLI/script' :
    'Unknown';

  const os =
    /Windows NT 10/.test(ua) ? 'Windows 10/11' :
    /Windows NT/.test(ua) ? 'Windows' :
    /Android/.test(ua) ? 'Android' :
    /iPhone|iPad|iOS/.test(ua) ? 'iOS' :
    /Mac OS X/.test(ua) ? 'macOS' :
    /Linux/.test(ua) ? 'Linux' :
    'Unknown';

  const bot = /bot|crawler|spider|headless|preview/i.test(ua) ? 'yes' : 'no';
  return { browser, os, bot };
}

async function geoLookup(ip) {
  if (isPrivate(ip)) return { status: 'private' };
  try {
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}` +
        `?fields=status,message,country,countryCode,regionName,city,zip,lat,lon,timezone,isp,org,as,mobile,proxy,hosting,query`,
      { signal: AbortSignal.timeout(4000) }
    );
    const data = await res.json();
    if (data.status !== 'success') return { status: 'fail', message: data.message };
    return { status: 'ok', ...data };
  } catch {
    return { status: 'fail', message: 'lookup timeout/error' };
  }
}

// ---------- rate limit (in-memory; swap for Redis in prod) ----------
const hits = new Map();

function rateLimit(req, res, next) {
  const key = clientIp(req);
  const now = Date.now();
  const rec = hits.get(key) ?? { count: 0, reset: now + Number(RATE_LIMIT_WINDOW_MS) };

  if (now > rec.reset) {
    rec.count = 0;
    rec.reset = now + Number(RATE_LIMIT_WINDOW_MS);
  }
  rec.count += 1;
  hits.set(key, rec);

  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  }

  if (rec.count > Number(RATE_LIMIT_MAX)) {
    return res.status(429).json({ ok: false, error: 'rate limited' });
  }
  next();
}

// ---------- discord ----------

async function sendToDiscord(payload) {
  const res = await fetch(DISCORD_WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });

  if (res.status === 429) {
    const { retry_after } = await res.json().catch(() => ({ retry_after: 1 }));
    await new Promise((r) => setTimeout(r, (retry_after ?? 1) * 1000));
    return sendToDiscord(payload);
  }
  if (!res.ok) throw new Error(`webhook ${res.status}: ${await res.text()}`);
}

// ---------- route ----------

app.post('/api/collect', rateLimit, async (req, res) => {
  const ip = clientIp(req);
  const ua = req.headers['user-agent'] ?? '';
  const { browser, os, bot } = parseUa(ua);
  const geo = await geoLookup(ip);

  const body = req.body ?? {};
  const source = clip(req.headers.referer || body.referrer || 'direct', 500);
  const visitId = crypto.randomBytes(4).toString('hex');

  const location =
    geo.status === 'ok'
      ? [geo.city, geo.regionName, geo.zip, geo.country].filter(Boolean).join(', ')
      : geo.status === 'private'
        ? 'Local / private network'
        : `lookup failed (${geo.message ?? 'unknown'})`;

  const embed = {
    title: `New hit — ${esc(ip)}`,
    color: geo.status === 'ok' ? 0x5865f2 : 0x95a5a6,
    timestamp: new Date().toISOString(),
    description: `[Open in map](https://www.google.com/maps?q=${geo.lat ?? 0},${geo.lon ?? 0})`,
    fields: [
      { name: 'IP', value: `\`${esc(ip)}\``, inline: true },
      { name: 'Visit ID', value: `\`${visitId}\``, inline: true },
      { name: 'Bot?', value: bot, inline: true },
      { name: 'Location', value: esc(location), inline: false },
      { name: 'ISP / Org', value: esc(geo.isp ?? geo.org ?? '—'), inline: true },
      { name: 'ASN', value: esc(geo.as ?? '—'), inline: true },
      { name: 'Timezone', value: esc(geo.timezone ?? '—'), inline: true },
      { name: 'Flags', value: `proxy: ${geo.proxy ?? '?'} · hosting: ${geo.hosting ?? '?'} · mobile: ${geo.mobile ?? '?'}`, inline: false },
      { name: 'Device', value: `${browser} on ${os}`, inline: true },
      { name: 'User-Agent', value: `\`${esc(ua, 400)}\``, inline: false },
      { name: 'Referrer', value: esc(source, 400), inline: false },
      { name: 'Page', value: esc(body.url ?? '—', 400), inline: false },
      { name: 'Screen / Lang', value: `${esc(body.screen ?? '—')} · ${esc(body.language ?? '—')}`, inline: true },
      { name: 'Client TZ', value: esc(body.timezone ?? '—'), inline: true },
      { name: 'Headers', value: `\`\`\`${esc(
        ['accept-language', 'sec-ch-ua-platform', 'dnt']
          .map((h) => `${h}: ${req.headers[h] ?? '—'}`)
          .join('\n'), 500)}\`\`\``, inline: false },
    ],
    footer: { text: `via ${new URL(PUBLIC_URL).hostname}` },
  };

  try {
    await sendToDiscord({
      username: 'IP Logger',
      allowed_mentions: { parse: [] },
      embeds: [embed],
    });
  } catch (err) {
    console.error('discord send failed:', err.message);
    return res.status(502).json({ ok: false, error: 'delivery failed', visitId });
  }

  res.json({ ok: true, visitId });
});

// Pixel variant: <img src="/api/pixel">  — works without JS
app.get('/api/pixel', rateLimit, async (req, res) => {
  const ip = clientIp(req);
  const geo = await geoLookup(ip);
  sendToDiscord({
    username: 'IP Logger (pixel)',
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `Pixel hit — ${ip}`,
      color: 0x95a5a6,
      timestamp: new Date().toISOString(),
      fields: [
        { name: 'Location', value: esc(geo.status === 'ok' ? `${geo.city}, ${geo.country}` : '—'), inline: true },
        { name: 'UA', value: `\`${esc(req.headers['user-agent'] ?? '—', 300)}\``, inline: false },
      ],
    }],
  }).catch((e) => console.error(e.message));

  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' });
  res.send(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
});

app.get('/api/health', (_req, res) => res.json({ ok: true, uptime: process.uptime() }));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ ok: false });
});

app.listen(PORT, () => console.log(`listening on :${PORT}`));