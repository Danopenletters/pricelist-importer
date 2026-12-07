/* CoreBridge proxy: one connection per centre, read-only towards CoreBridge.
 *
 * The app is a static site, so CoreBridge keys can never live in the page. Each centre has its own CoreBridge
 * account, so each centre has its own pair of keys. Admins paste them in Settings; this Worker checks them
 * against CoreBridge, encrypts them (AES-GCM, with the CB_ENC_KEY secret) and stores only the encrypted copy in the
 * Supabase table cb_connections. They are never sent back to the browser. To read a centre's materials the Worker
 * loads that centre's encrypted keys, decrypts them in memory and makes a GET request to CoreBridge.
 *
 * Who may do what (checked against Supabase on every call):
 *   admins       any centre: connect, replace or remove keys, and read materials
 *   centre users their own centre only: read materials
 *
 *   GET    /cb/connections                 -> all centres' status (admin)
 *   GET    /cb/status?centre=X             -> { configured, hint, updated_at }
 *   POST   /cb/connection?centre=X         -> test the keys with CoreBridge, then save them encrypted (admin)
 *   DELETE /cb/connection?centre=X         -> remove a centre's keys (admin)
 *   GET    /cb/materials?centre=X          -> { items, total, hasPrices, debug }
 *   GET    /cb/material?centre=X&id=123    -> { item }
 *   GET    /cb/assemblies?centre=X          -> product names (admin, read-only)
 *   GET    /cb/assembly?centre=X&id=123    -> raw product + member list (admin)
 *   GET    /cb/raw?centre=X&id=123         -> { item } the whole record (admin tool for finding fields)
 *
 * Nothing but GET is ever sent to CoreBridge, so nothing in CoreBridge can be created, changed or deleted from here.
 * POST and DELETE only touch our own cb_connections table. Everything else is served from the static assets. */

const UPSTREAM = 'https://developer-api.corebridge.net/api/v1/api/materialpart';
const ASSEMBLY = 'https://developer-api.corebridge.net/api/v1/api/assemblypart';
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const reply = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...JSON_HEADERS, ...extra } });

/* ---------- who is calling ---------- */
async function whoIs(request, env) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { error: reply({ error: 'Sign in to use CoreBridge.' }, 401) };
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
    const r = await fetch(env.SUPABASE_URL + '/rest/v1/profiles?select=role,centre&user_id=eq.' + encodeURIComponent(u.id), { headers: h });
    const rows = r.ok ? await r.json() : [];
    if (!rows[0]) return { error: reply({ error: 'Your account has no profile yet.' }, 403) };
    return { h, admin: rows[0].role === 'admin', centre: rows[0].centre || '' };
  } catch (e) { return { error: reply({ error: 'Could not check your permissions.' }, 502) }; }
}

/* ---------- encryption of the saved keys ---------- */
const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64e = u => btoa(String.fromCharCode(...u));
async function aesKey(env) {
  if (!env.CB_ENC_KEY) throw Object.assign(new Error('enc_missing'), { code: 'enc_missing' });
  let raw; try { raw = b64d(String(env.CB_ENC_KEY).trim()); } catch (e) { raw = new Uint8Array(0); }
  if (raw.length !== 32) throw Object.assign(new Error('enc_bad'), { code: 'enc_bad' });
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
/* the centre name is bound into the ciphertext, so one centre's row cannot be copied onto another */
async function seal(env, centre, obj) {
  const key = await aesKey(env), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(centre) }, key, new TextEncoder().encode(JSON.stringify(obj))));
  return { iv: b64e(iv), ct: b64e(ct) };
}
async function unseal(env, centre, enc) {
  const key = await aesKey(env);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(enc.iv), additionalData: new TextEncoder().encode(centre) }, key, b64d(enc.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
const encError = e => e && e.code === 'enc_missing' ? reply({ error: 'The server is missing its CB_ENC_KEY secret. Settings → CoreBridge connections explains how to add it.', code: 'enc_missing' }, 503)
  : e && e.code === 'enc_bad' ? reply({ error: 'The CB_ENC_KEY secret is not a 32-byte base64 value. Settings → CoreBridge connections explains how to make one.', code: 'enc_bad' }, 503)
  : reply({ error: 'The saved keys could not be unlocked. Connect this centre again.', code: 'unlock' }, 500);

/* ---------- our own table (row-level security applies, because the caller's own sign-in is used) ---------- */
async function sb(env, who, path, init = {}) {
  return fetch(env.SUPABASE_URL + '/rest/v1/' + path, { ...init, headers: { ...who.h, 'content-type': 'application/json', ...(init.headers || {}) } });
}
const noTable = async r => { if (r.ok) return null; let j = null; try { j = await r.clone().json(); } catch (e) {} return (r.status === 404 || (j && /PGRST205|42P01/.test(JSON.stringify(j)))) ? reply({ error: 'The cb_connections table is missing. Run supabase/cb_connections.sql once in the Supabase SQL Editor.', code: 'no_table' }, 503) : reply({ error: 'Could not read the saved connections (' + r.status + ').' }, 502); };

/* ---------- CoreBridge (GET only) ---------- */
const num = v => (typeof v === 'number' && isFinite(v) ? v : (v == null ? null : (isFinite(Number(v)) ? Number(v) : null)));
/* Keep only what the app needs. CoreBridge sends PascalCase (Name, SKU, EstimatingCost) while its docs show camelCase,
   so keys are read case-insensitively. cost/price stay undefined when the record does not carry the field at all. */
function slim(m) {
  const L = {};
  for (const k in m) L[k.toLowerCase()] = m[k];
  const pick = (...ks) => { for (const k of ks) if (L[k] != null) return L[k]; return undefined; };
  const sku = pick('sku', 'internalsku'), name = pick('name', 'displayname', 'label');
  const o = { id: pick('id', 'materialpartid', 'partid', 'value'), sku: sku == null ? '' : String(sku), name: name == null ? '' : String(name), active: L.isactive !== false };
  const cats = L.categories || L.materialcategories || L.materialcategory;
  if (Array.isArray(cats)) o.cats = cats.map(c => (c && typeof c === 'object') ? { id: c.ID != null ? c.ID : c.id, name: String(c.Name || c.name || c.DisplayName || '') } : { id: c, name: '' });
  if ('assemblytype' in L) o.atype = L.assemblytype;
  if ('assemblysubtype' in L) o.asub = L.assemblysubtype;
  if ('hideinorderentry' in L) o.hide = !!L.hideinorderentry;
  if ('estimatingcost' in L) o.cost = num(L.estimatingcost);
  if ('estimatingprice' in L) o.price = num(L.estimatingprice);
  return o;
}
const asList = j => Array.isArray(j) ? j : (j && (j.data || j.items || j.value || j.results || j.materials)) || [];

async function upstream(creds, path, query, base) {
  let r;
  try { r = await fetch((base || UPSTREAM) + path + (query || ''), { method: 'GET', headers: { 'Ocp-Apim-Subscription-Key': creds.k, authorization: 'Bearer ' + creds.t, accept: 'application/json' } }); }
  catch (e) { return { error: reply({ error: 'Could not reach CoreBridge.' }, 502) }; }
  if (r.status === 429) return { error: reply({ error: 'CoreBridge is rate limiting requests. Try again in a moment.', retry: true }, 429, { 'retry-after': r.headers.get('retry-after') || '10' }) };
  if (r.status === 401 || r.status === 403) return { error: reply({ error: 'CoreBridge did not accept these keys. Check them, or create a new key pair in CoreBridge.', code: 'rejected' }, 502) };
  if (r.status === 404) return { error: reply({ error: 'Not found in CoreBridge.' }, 404) };
  if (!r.ok) return { error: reply({ error: 'CoreBridge returned an error (' + r.status + ').' }, 502) };
  try { return { json: await r.json() }; } catch (e) { return { error: reply({ error: 'CoreBridge sent a reply the app could not read.' }, 502) }; }
}

async function listMaterials(creds) {
  const r = await upstream(creds, '', '?isactive=true');
  if (r.error) return r;
  const raw = asList(r.json);
  let items = raw.map(slim), source = 'list', simpleKeys = [];
  const named = x => x.sku || x.name;
  if (items.length && items.filter(named).length < items.length / 2) {
    /* a bare list: the "simple" list carries names and SKUs */
    const r2 = await upstream(creds, '/simplelist', '?isactive=true');
    if (!r2.error) {
      const l2 = asList(r2.json).map(slim), byId = new Map(l2.map(x => [x.id, x])), have = new Set(items.map(x => x.id));
      items = items.map(x => { const y = byId.get(x.id); return y ? { ...x, sku: x.sku || y.sku, name: x.name || y.name } : x; });
      l2.forEach(y => { if (!have.has(y.id)) items.push(y); });
      source = 'simplelist'; simpleKeys = Object.keys(asList(r2.json)[0] || {}).slice(0, 30);
    }
  }
  const debug = { source, withSku: items.filter(x => x.sku).length, withName: items.filter(x => x.name).length, withId: items.filter(x => /^\d+$/.test(String(x.id))).length, keys: Object.keys(raw[0] || {}).slice(0, 30), simpleKeys };
  return { body: { items, total: items.length, hasPrices: items.some(x => x.cost != null || x.price != null), debug } };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), path = url.pathname;
    if (!path.startsWith('/cb/')) return env.ASSETS.fetch(request);

    const write = path === '/cb/connection';
    if (write ? !['POST', 'DELETE'].includes(request.method) : request.method !== 'GET')
      return reply({ error: write ? 'Use POST to save keys or DELETE to remove them.' : 'Read-only.' }, 405, { allow: write ? 'POST, DELETE' : 'GET' });

    const who = await whoIs(request, env);
    if (who.error) return who.error;

    /* all centres at once, for the Settings table */
    if (path === '/cb/connections') {
      if (!who.admin) return reply({ error: 'Only network admins can see every centre.' }, 403);
      const r = await sb(env, who, 'cb_connections?select=centre,hint,updated_at');
      const bad = await noTable(r); if (bad) return bad;
      return reply({ connections: (await r.json()).map(c => ({ centre: c.centre, hint: c.hint, updated_at: c.updated_at })), encReady: !!env.CB_ENC_KEY });
    }

    const centre = (url.searchParams.get('centre') || '').trim();
    if (!centre || centre.length > 80) return reply({ error: 'Say which centre.' }, 400);
    if (!who.admin && who.centre !== centre) return reply({ error: 'You can only use CoreBridge for your own centre.' }, 403);
    const q = 'centre=eq.' + encodeURIComponent(centre);

    if (path === '/cb/status') {
      const r = await sb(env, who, 'cb_connections?select=hint,updated_at&' + q);
      const bad = await noTable(r); if (bad) return bad;
      const row = (await r.json())[0];
      return reply({ configured: !!row, hint: row ? row.hint : '', updated_at: row ? row.updated_at : null, encReady: !!env.CB_ENC_KEY });
    }

    if (write) {
      if (!who.admin) return reply({ error: 'Only network admins can change CoreBridge connections.' }, 403);
      if (request.method === 'DELETE') {
        const r = await sb(env, who, 'cb_connections?' + q, { method: 'DELETE', headers: { prefer: 'return=minimal' } });
        const bad = await noTable(r); if (bad) return bad;
        return reply({ ok: true });
      }
      let b; try { b = await request.json(); } catch (e) { return reply({ error: 'Send the keys as JSON.' }, 400); }
      const k = String((b && b.key) || '').trim(), t = String((b && b.token) || '').trim().replace(/^Bearer\s+/i, '');
      if (!k || !t) return reply({ error: 'Paste both the subscription key and the authentication token.' }, 400);
      if (k.length > 200 || t.length > 4000) return reply({ error: 'Those values look too long to be CoreBridge keys.' }, 400);
      let enc; try { enc = await seal(env, centre, { k, t }); } catch (e) { return encError(e); }
      const test = await listMaterials({ k, t });             /* only keys CoreBridge accepts are saved */
      if (test.error) return test.error;
      const r = await sb(env, who, 'cb_connections?on_conflict=centre', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ centre, enc, hint: k.slice(-4), updated_at: new Date().toISOString() }) });
      const bad = await noTable(r); if (bad) return bad;
      return reply({ ok: true, total: test.body.total });
    }

    /* everything below reads from CoreBridge with this centre's saved keys */
    const r0 = await sb(env, who, 'cb_connections?select=enc&' + q);
    const bad0 = await noTable(r0); if (bad0) return bad0;
    const row = (await r0.json())[0];
    if (!row) return reply({ error: centre + ' is not connected to CoreBridge yet. ' + (who.admin ? 'Add its keys in Settings → CoreBridge connections.' : 'Ask the network admin to connect it.'), code: 'not_configured' }, 503);
    let creds; try { creds = await unseal(env, centre, row.enc); } catch (e) { return encError(e); }

    if (path === '/cb/materials') {
      const r = await listMaterials(creds);
      return r.error || reply(r.body);
    }
    if (path === '/cb/material' || path === '/cb/raw') {
      if (path === '/cb/raw' && !who.admin) return reply({ error: 'Only network admins can use this.' }, 403);
      const id = url.searchParams.get('id') || '';
      if (!/^\d{1,12}$/.test(id)) return reply({ error: 'Bad id.' }, 400);
      const r = await upstream(creds, '/' + id, '');
      if (r.error) return r.error;
      return reply({ item: path === '/cb/raw' ? r.json : slim(r.json || {}) });
    }
    /* products (assemblies): read-only look at what CoreBridge really sends, so a product view can be built on it */
    if (path === '/cb/assemblies') {
      if (!who.admin) return reply({ error: 'Only network admins can use this.' }, 403);
      const r = await upstream(creds, '/simplelist', '?isactive=true', ASSEMBLY);
      if (r.error) return r.error;
      const items = asList(r.json).map(slim);
      return reply({ items, total: items.length, keys: Object.keys(asList(r.json)[0] || {}).slice(0, 30) });
    }
    if (path === '/cb/productcats') {
      /* material categories each product lets a quoter pick from; a few products per call (Workers cap sub-requests) */
      const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean).slice(0, 12);
      if (!ids.length || ids.some(i => !/^\d{1,12}$/.test(i))) return reply({ error: 'Bad ids.' }, 400);
      const out = []; let limited = false, wait = 10;
      for (const id of ids) {
        const a = await upstream(creds, '/' + id, '', ASSEMBLY);
        if (a.error) { if (a.error.status === 429) { limited = true; wait = Number(a.error.headers.get('retry-after')) || 10; break; } out.push({ id, error: true }); continue; }
        const j = a.json || {}, cats = [], comps = [];
        for (const v of (j.Variables || [])) {
          if (v.DataType !== -12000) continue;
          try { const l = JSON.parse(v.ListValuesJSON || '{}'); (l.Categories || []).forEach(c => cats.push({ id: c.ID, name: c.Name })); (l.Components || []).forEach(c => comps.push(c.ID != null ? c.ID : c)); } catch (e) {}
        }
        out.push({ id, name: j.Name || '', cats, comps, active: j.IsActive !== false, atype: j.AssemblyType, asub: j.AssemblySubType, hide: !!j.HideInOrderEntry });
      }
      return reply({ products: out, limited, wait });
    }
    if (path === '/cb/assembly') {
      if (!who.admin) return reply({ error: 'Only network admins can use this.' }, 403);
      const id = url.searchParams.get('id') || '';
      if (!/^\d{1,12}$/.test(id)) return reply({ error: 'Bad id.' }, 400);
      const a = await upstream(creds, '/' + id, '', ASSEMBLY);
      if (a.error) return a.error;
      const m = await upstream(creds, '/' + id + '/memberlist', '', ASSEMBLY);
      return reply({ item: a.json, members: m.error ? null : m.json, membersError: m.error ? 'The member list did not load.' : '' });
    }
    return reply({ error: 'Unknown CoreBridge route.' }, 404);
  },
};
