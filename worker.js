const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

const json = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', ...CORS } });

const clip = (v, n = 1000) => {
  if (v == null) return '—';
  const s = String(v);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const esc = (v) => clip(v).replace(/([\\`*_~|>])/g, '\\$1');

const PAGE = `<!doctype html><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>Logged</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#0f1115;color:#e6e8eb;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}#o{font:13px ui-monospace,monospace;color:#8b95a5}</style>
<h1>Logged.</h1><p id=o>sending…</p>
<script>
const p={url:location.href,referrer:document.referrer||'direct',screen:screen.width+'x'+screen.height,
language:navigator.language,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
cores:navigator.hardwareConcurrency,memory:navigator.deviceMemory,touch:navigator.maxTouchPoints>0};
fetch('/api/collect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(p)})
.then(async r=>({s:r.status,d:await r.json().catch(()=>({}))}))
.then(({s,d})=>{o.textContent=d.ok?'visit '+d.visitId:'failed '+s+': '+(d.error||'unknown')})
.catch(e=>o.textContent='network error: '+e.message);
</script>`;

async function post(env, payload) {
  const r = await fetch(env.DISCORD_WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (r.status === 429) {
    const { retry_after } = await r.json().catch(() => ({ retry_after: 1 }));
    await new Promise((res) => setTimeout(res, (retry_after ?? 1) * 1000));
    return post(env, payload);
  }
  if (!r.ok) throw new Error(`webhook ${r.status}`);
}

function geoOf(cf = {}) {
  return [cf.city, cf.region, cf.postalCode, cf.country].filter(Boolean).join(', ') || 'unknown';
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const cf = request.cf || {};
    const ua = request.headers.get('user-agent') || '';

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/') {
      return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/api/health') {
      return json({ ok: true, webhook: Boolean(env.DISCORD_WEBHOOK) });
    }

    if (url.pathname === '/api/pixel') {
      const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (c) => c.charCodeAt(0));
      ctx.waitUntil(post(env, {
        username: 'IP Logger', allowed_mentions: { parse: [] },
        embeds: [{
          title: `Pixel hit — ${esc(ip)}`, color: 0x95a5a6, timestamp: new Date().toISOString(),
          fields: [
            { name: 'Location', value: esc(geoOf(cf)), inline: true },
            { name: 'UA', value: `\`${esc(ua, 300)}\``, inline: false },
          ],
        }],
      }).catch((e) => console.error(e.message)));
      return new Response(gif, { headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store', ...CORS } });
    }

    if (url.pathname === '/api/collect' && request.method === 'POST') {
      if (!env.DISCORD_WEBHOOK) return json({ ok: false, error: 'no webhook configured' }, 500);

      const body = await request.json().catch(() => ({}));
      const visitId = crypto.randomUUID().slice(0, 8);

      try {
        await post(env, {
          username: 'IP Logger',
          allowed_mentions: { parse: [] },
          embeds: [{
            title: `New hit — ${esc(ip)}`,
            color: 0x5865f2,
            timestamp: new Date().toISOString(),
            description: cf.latitude ? `[map](https://www.google.com/maps?q=${cf.latitude},${cf.longitude})` : undefined,
            fields: [
              { name: 'IP', value: `\`${esc(ip)}\``, inline: true },
              { name: 'Visit ID', value: `\`${visitId}\``, inline: true },
              { name: 'Colo', value: esc(cf.colo), inline: true },
              { name: 'Location', value: esc(geoOf(cf)), inline: false },
              { name: 'ASN', value: esc(cf.asn), inline: true },
              { name: 'Org', value: esc(cf.asOrganization), inline: true },
              { name: 'Timezone', value: esc(cf.timezone), inline: true },
              { name: 'Bot score', value: esc(cf.botManagement?.score), inline: true },
              { name: 'Protocol', value: `${esc(cf.httpProtocol)} · TLS ${esc(cf.tlsVersion)}`, inline: true },
              { name: 'UA', value: `\`${esc(ua, 400)}\``, inline: false },
              { name: 'Referrer', value: esc(request.headers.get('referer') || body.referrer, 400), inline: false },
              { name: 'Page', value: esc(body.url, 400), inline: false },
              { name: 'Screen / Lang', value: `${esc(body.screen)} · ${esc(body.language)}`, inline: true },
              { name: 'Client TZ', value: esc(body.timezone), inline: true },
            ],
            footer: { text: `via ${url.host}` },
          }],
        });
      } catch (e) {
        console.error(e.message);
        return json({ ok: false, error: e.message, visitId }, 502);
      }
      return json({ ok: true, visitId });
    }

    return json({ ok: false, error: 'not found' }, 404);
  },
};