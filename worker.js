/* CoreBridge read-only proxy.
 *
 * The app is a static site, so CoreBridge keys can never live in the page. This Worker holds them as
 * Cloudflare secrets (CB_KEY = subscription key, CB_TOKEN = authentication token), checks that the caller
 * is a signed-in network admin (Supabase), and forwards a small, fixed set of GET requests.
 *
 *   GET /cb/status          -> { configured: true|false }
 *   GET /cb/materials       -> { items: [...], total, hasPrices }   (list, trimmed to the fields the app uses)
 *   GET /cb/material?id=123 -> { item: {...} }                     (one material, used when the list has no prices)
 *
 * It never sends anything but GET to CoreBridge, so nothing can be changed or deleted from here.
 * Everything else is served from the static assets as before. */

const UPSTREAM = 'https://developer-api.corebridge.net/api/v1/api/materialpart';
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

const reply = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...JSON_HEADERS, ...extra } });

/* Only a signed-in network admin may use the proxy. */
async function adminOnly(request, env) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!token) return { error: reply({ error: 'Sign in as a network admin to use CoreBridge.' }, 401) };
  if (!env.SUPABASE_URL || !env.SUPABASE_KEY) return { error: reply({ error: 'The server is missing its Supabase settings.' }, 503) };
  const h = { apikey: env.SUPABASE_KEY, authorization: 'Bearer ' + token };
  let u;
  try {
    const r = await fetch(env.SUPABASE_URL + '/auth/v1/user', { headers: h });
    if (!r.ok) return { error: reply({ error: 'Your session has expired. Sign in again.' }, 401) };
    u = await r.json();
  } catch (e) { return { error: reply({ error: 'Could not check your sign-in.' }, 502) }; }
  if (!u || !u.id) return { error: reply({ error: 'Your session has expired. Sign in again.' }, 401) };
  try {
    const r = await fetch(env.SUPABASE_URL + '/rest/v1/profiles?select=role&user_id=eq.' + encodeURIComponent(u.id), { headers: h });
    const rows = r.ok ? await r.json() : [];
    if (!rows[0] || rows[0].role !== 'admin') return { error: reply({ error: 'Only network admins can use CoreBridge.' }, 403) };
  } catch (e) { return { error: reply({ error: 'Could not check your permissions.' }, 502) }; }
  return { user: u };
}

const num = v => (typeof v === 'number' && isFinite(v) ? v : (v == null ? null : (isFinite(Number(v)) ? Number(v) : null)));

/* Keep only what the app needs; the full record has 59 fields. `cost`/`price` are undefined (not null) when the
   source record does not carry the field at all, so the app can tell "not in the list" from "not set". */
function slim(m) {
  /* CoreBridge sends PascalCase (Name, SKU, EstimatingCost) while its docs show camelCase, so read keys case-insensitively */
  const L = {};
  for (const k in m) L[k.toLowerCase()] = m[k];
  const pick = (...ks) => { for (const k of ks) if (L[k] != null) return L[k]; return undefined; };
  const sku = pick('sku', 'internalsku'), name = pick('name', 'displayname', 'label');
  const o = { id: pick('id', 'materialpartid', 'partid', 'value'), sku: sku == null ? '' : String(sku), name: name == null ? '' : String(name), active: L.isactive !== false };
  if ('estimatingcost' in L) o.cost = num(L.estimatingcost);
  if ('estimatingprice' in L) o.price = num(L.estimatingprice);
  return o;
}
const asList = j => Array.isArray(j) ? j : (j && (j.data || j.items || j.value || j.results || j.materials)) || [];

async function upstream(env, path, query) {
  const url = UPSTREAM + path + (query || '');
  const r = await fetch(url, { method: 'GET', headers: { 'Ocp-Apim-Subscription-Key': env.CB_KEY, authorization: 'Bearer ' + env.CB_TOKEN, accept: 'application/json' } });
  if (r.status === 429) return { error: reply({ error: 'CoreBridge is rate limiting requests. Try again in a moment.', retry: true }, 429, { 'retry-after': r.headers.get('retry-after') || '10' }) };
  if (r.status === 401 || r.status === 403) return { error: reply({ error: 'CoreBridge did not accept the saved keys. Check or rotate them.' }, 502) };
  if (r.status === 404) return { error: reply({ error: 'Not found in CoreBridge.' }, 404) };
  if (!r.ok) return { error: reply({ error: 'CoreBridge returned an error (' + r.status + ').' }, 502) };
  try { return { json: await r.json() }; } catch (e) { return { error: reply({ error: 'CoreBridge sent a reply the app could not read.' }, 502) }; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/cb/')) return env.ASSETS.fetch(request);
    if (request.method !== 'GET') return reply({ error: 'Read-only.' }, 405, { allow: 'GET' });

    const who = await adminOnly(request, env);
    if (who.error) return who.error;

    const configured = !!(env.CB_KEY && env.CB_TOKEN);
    const missing = ['CB_KEY', 'CB_TOKEN'].filter(k => !env[k]);
    /* names only, never values: lets the admin spot a misspelt or missing secret */
    const similar = Object.keys(env).filter(k => /^cb/i.test(k.trim()) || /core/i.test(k));
    if (url.pathname === '/cb/status') return reply({ configured, missing, similar });
    if (!configured) return reply({ error: 'CoreBridge is not connected yet. The server cannot see: ' + missing.join(' and ') + '.' + (similar.length ? ' It does see: ' + similar.join(', ') + '.' : ' It sees no CoreBridge secrets at all.'), code: 'not_configured' }, 503);

    if (url.pathname === '/cb/materials') {
      const r = await upstream(env, '', '?isactive=true');
      if (r.error) return r.error;
      const raw = asList(r.json);
      let items = raw.map(slim), source = 'list', simpleKeys = [];
      const named = x => x.sku || x.name;
      if (items.filter(named).length < items.length / 2) {
        /* the full list can come back as bare records; the "simple" list carries names and SKUs */
        const r2 = await upstream(env, '/simplelist', '?isactive=true');
        if (!r2.error) {
          const l2 = asList(r2.json).map(slim), byId = new Map(l2.map(x => [x.id, x])), have = new Set(items.map(x => x.id));
          items = items.map(x => { const y = byId.get(x.id); return y ? { ...x, sku: x.sku || y.sku, name: x.name || y.name } : x; });
          l2.forEach(y => { if (!have.has(y.id)) items.push(y); });
          source = 'simplelist'; simpleKeys = Object.keys(asList(r2.json)[0] || {}).slice(0, 30);
        }
      }
      const debug = { source, withSku: items.filter(x => x.sku).length, withName: items.filter(x => x.name).length, withId: items.filter(x => /^\d+$/.test(String(x.id))).length, keys: Object.keys(raw[0] || {}).slice(0, 30), simpleKeys };
      return reply({ items, total: items.length, hasPrices: items.some(x => x.cost != null || x.price != null), debug });
    }
    if (url.pathname === '/cb/material') {
      const id = url.searchParams.get('id') || '';
      if (!/^\d{1,12}$/.test(id)) return reply({ error: 'Bad id.' }, 400);
      const r = await upstream(env, '/' + id, '');
      if (r.error) return r.error;
      return reply({ item: slim(r.json || {}) });
    }
    if (url.pathname === '/cb/raw') {
      /* the whole record for one material, so an admin can see which field holds which price */
      const id = url.searchParams.get('id') || '';
      if (!/^\d{1,12}$/.test(id)) return reply({ error: 'Bad id.' }, 400);
      const r = await upstream(env, '/' + id, '');
      if (r.error) return r.error;
      return reply({ item: r.json });
    }
    return reply({ error: 'Unknown CoreBridge route.' }, 404);
  },
};
