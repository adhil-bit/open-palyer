// Live numbers for the website's stats strip.
//
//   GET  /api/stats → { downloads, visits }
//   POST /api/stats → counts one visit, then the same answer
//
// downloads: how many times the apps were downloaded from GitHub Releases (APK, .exe, .dmg, .deb,
//   AppImage). GitHub keeps these counts; installs themselves can't be counted without tracking.
// visits: one anonymous number in Upstash Redis — no cookies, no IP addresses, nothing per visitor.
//   Needs the Upstash integration from the Vercel Marketplace (Storage → Upstash for Redis), which
//   sets KV_REST_API_URL and KV_REST_API_TOKEN. Without it, visits is null and the page hides it.

const OWNER = 'adhil-bit', REPO = 'open-palyer';
const KEY = 'op:visits';
const INSTALLER = /\.(apk|exe|dmg|deb|appimage)$/i;
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless/i;

let dl = null, dlAt = 0;   // download counts, cached per server instance for 10 minutes
async function downloads() {
  if (dl && Date.now() - dlAt < 600000) return dl;
  const token = process.env.GITHUB_TOKEN;
  const get = (page, auth) => fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases?per_page=100&page=${page}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'open-player-stats', ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const sum = { total: 0, android: 0, computers: 0, torrent: 0 };
  for (let page = 1; page <= 10; page++) {
    let r = await get(page, !!token);
    if (!r.ok && token) r = await get(page, false);   // a token without access to releases: public data works without one
    if (!r.ok) throw Object.assign(new Error(`GitHub error ${r.status}`), { status: 502 });
    const releases = await r.json();
    for (const rel of releases) for (const a of rel.assets || []) {
      if (!INSTALLER.test(a.name)) continue;
      const n = a.download_count || 0;
      sum.total += n;
      if (/torrent/i.test(a.name)) sum.torrent += n;
      else if (/\.apk$/i.test(a.name)) sum.android += n;
      else sum.computers += n;
    }
    if (releases.length < 100) break;
  }
  dl = sum; dlAt = Date.now();
  return sum;
}

async function redis(cmd) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const r = await fetch(`${url.replace(/\/$/, '')}/${cmd}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) return null;
  return j.result == null ? 0 : +j.result;
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).end(JSON.stringify({ error: 'Method not allowed' }));
  }
  const count = req.method === 'POST' && !BOT.test(req.headers['user-agent'] || '');
  const [d, visits] = await Promise.all([
    downloads().catch(() => null),
    redis(count ? `incr/${KEY}` : `get/${KEY}`).catch(() => null),
  ]);
  res.setHeader('Cache-Control', req.method === 'GET' ? 'public, s-maxage=300, stale-while-revalidate=600' : 'no-store');
  return res.status(200).end(JSON.stringify({ downloads: d, visits }));
};
