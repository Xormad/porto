// Price relay + private portfolio storage.
//
// /prices     : the app asks for prices, the relay asks Yahoo Finance (Yahoo blocks web pages).
// /portfolio  : your holdings, stored privately in Cloudflare KV. Needs your app key.
// /admin      : lets Claude add holdings for you. Only accepted from this repo's GitHub
//               "admin" workflow (proven with a GitHub-signed token), and the holdings inside
//               are encrypted so they never appear in the public repo or its logs.

const ALLOWED_ORIGINS = ["https://xormad.github.io"];
const MAX_SYMBOLS = 40;
const SYMBOL_RE = /^[A-Za-z0-9.\-=^]{1,20}$/;
const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const ADMIN_AUDIENCE = "porto-relay";
const ADMIN_WORKFLOW = "Xormad/porto/.github/workflows/admin.yml@refs/heads/main";
const KV_KEY = "portfolio";
const MAX_BODY = 200_000;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/prices") return await prices(url, ctx, cors);
      if (url.pathname === "/search") return await search(url, cors);
      if (url.pathname === "/logo") return await logo(url, cors);
      if (url.pathname === "/portfolio") return await portfolio(request, env, cors);
      if (url.pathname === "/admin" && request.method === "POST") return await admin(request, env);
    } catch (e) {
      return json({ error: e.message || "error" }, e.status || 500, cors);
    }
    return json({ error: "not found" }, 404, cors);
  },
};

// ---------- ticker search (for the "Symbol" box) ----------
async function search(url, cors) {
  const q = (url.searchParams.get("q") || "").trim().slice(0, 40);
  if (!q) return json({ quotes: [] }, 200, cors);
  const yahoo = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`;
  const res = await fetch(yahoo, { headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" }, cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!res.ok) return json({ error: "search failed (" + res.status + ")" }, 502, cors);
  const d = await res.json();
  const quotes = (d.quotes || []).filter(x => x.symbol && SYMBOL_RE.test(x.symbol) && x.quoteType !== "OPTION").slice(0, 8)
    .map(x => ({ symbol: x.symbol, name: x.shortname || x.longname || "", exch: x.exchDisp || x.exchange || "", type: x.typeDisp || x.quoteType || "" }));
  return json({ quotes }, 200, { ...cors, "Cache-Control": "public, max-age=3600" });
}

// ---------- company logos (served with CORS so the app can draw them in dark mode) ----------
async function logo(url, cors) {
  const s = (url.searchParams.get("s") || "").toUpperCase();
  if (!SYMBOL_RE.test(s)) return new Response("bad symbol", { status: 400, headers: cors });
  const res = await fetch(`https://financialmodelingprep.com/image-stock/${encodeURIComponent(s)}.png`, { cf: { cacheTtl: 604800, cacheEverything: true } });
  const type = res.headers.get("Content-Type") || "";
  if (!res.ok || !type.startsWith("image/")) return new Response("no logo", { status: 404, headers: cors });
  return new Response(res.body, { headers: { ...cors, "Content-Type": type, "Cache-Control": "public, max-age=604800" } });
}

// ---------- prices ----------
async function prices(url, ctx, cors) {
  const symbols = [...new Set((url.searchParams.get("symbols") || "").split(",").map(s => s.trim()).filter(Boolean))];
  if (!symbols.length || symbols.length > MAX_SYMBOLS || !symbols.every(s => SYMBOL_RE.test(s)))
    return json({ error: `give 1 to ${MAX_SYMBOLS} valid symbols` }, 400, cors);
  const range = url.searchParams.get("range") === "5d" ? "5d" : "2y";
  const results = await Promise.all(symbols.map(s => fetchChart(s, range, ctx)));
  const out = { fetchedAt: new Date().toISOString(), prices: {}, errors: {} };
  results.forEach((r, i) => { if (r.error) out.errors[symbols[i]] = r.error; else out.prices[symbols[i]] = r; });
  return json(out, 200, cors);
}

async function fetchChart(symbol, range, ctx) {
  const yahoo = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  const cache = caches.default;
  const key = new Request(yahoo);
  let res = await cache.match(key);
  if (!res) {
    res = await fetch(yahoo, { headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" } });
    if (res.ok) {
      res = new Response(res.body, res);
      res.headers.set("Cache-Control", "max-age=60"); // reuse for 60 seconds
      ctx.waitUntil(cache.put(key, res.clone()));
    }
  }
  if (!res.ok) return { error: `Yahoo said ${res.status}` };
  let data;
  try { data = await res.json(); } catch { return { error: "bad response from Yahoo" }; }
  const r = data?.chart?.result?.[0];
  if (!r) return { error: data?.chart?.error?.description || "no data" };
  const m = r.meta || {};
  const ts = r.timestamp || [];
  const closes = r.indicators?.adjclose?.[0]?.adjclose || r.indicators?.quote?.[0]?.close || [];
  const dates = [], close = [];
  ts.forEach((t, i) => {
    if (closes[i] == null) return;
    dates.push(new Date((t + (m.gmtoffset || 0)) * 1000).toISOString().slice(0, 10));
    close.push(closes[i]);
  });
  if (m.regularMarketPrice != null && close.length) close[close.length - 1] = m.regularMarketPrice;
  return {
    symbol: m.symbol || symbol,
    name: m.longName || m.shortName || symbol,
    currency: m.currency || "USD",
    marketTime: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null,
    dates, close,
  };
}

// ---------- private portfolio (app) ----------
async function portfolio(request, env, cors) {
  if (!env.PORTFOLIO) throw httpError(503, "storage not set up");
  const stored = await env.PORTFOLIO.get("appkey_hash");
  const key = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!stored || !key || !timingSafeEqual(await sha256hex(key), stored)) throw httpError(401, "wrong or missing app key");
  if (request.method === "GET") {
    const doc = await env.PORTFOLIO.get(KV_KEY, "json");
    return json(doc || { holdings: null }, 200, { ...cors, "Cache-Control": "no-store" });
  }
  if (request.method === "PUT") {
    const body = await readJson(request);
    const doc = { holdings: clean(body.holdings), plan: body.plan || null, updatedAt: new Date().toISOString(), by: "app" };
    await env.PORTFOLIO.put(KV_KEY, JSON.stringify(doc));
    return json({ ok: true, updatedAt: doc.updatedAt }, 200, cors);
  }
  throw httpError(405, "method not allowed");
}

// ---------- admin (Claude, via GitHub workflow) ----------
async function admin(request, env) {
  if (!env.PORTFOLIO || !env.ADMIN_PRIVATE_KEY) throw httpError(503, "storage not set up");
  await verifyGithubToken((request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""));
  const body = await readJson(request);
  const msg = JSON.parse(await decrypt(body.payload, env.ADMIN_PRIVATE_KEY));
  const cur = (await env.PORTFOLIO.get(KV_KEY, "json")) || { holdings: [], plan: null };
  let holdings = cur.holdings || [];
  if (msg.appKey) await env.PORTFOLIO.put("appkey_hash", await sha256hex(msg.appKey));
  if (msg.op === "replace") holdings = clean(msg.holdings);
  else if (msg.op === "merge") holdings = merge(holdings, clean(msg.holdings));
  const doc = { holdings, plan: msg.plan || cur.plan || null, updatedAt: new Date().toISOString(), by: "claude" };
  if (msg.op || msg.plan) await env.PORTFOLIO.put(KV_KEY, JSON.stringify(doc));
  return json({ ok: true, op: msg.op || null, count: holdings.length, appKeySet: !!msg.appKey }, 200, {});
}

/* Merge: a stock's position rows are replaced by the new ones for that symbol,
   manual assets are matched by name, dividends are added unless already there. */
function merge(oldList, add) {
  const syms = new Set(add.filter(h => !h.manual && !h.div).map(h => h.symbol));
  const names = new Set(add.filter(h => h.manual).map(h => h.name.toLowerCase()));
  const divKey = h => [h.symbol, h.date, h.bonus, h.cash, h.reinvestQty, h.reinvestPrice].join("|");
  const oldDivs = new Set(oldList.filter(h => h.div).map(divKey));
  const kept = oldList.filter(h => h.div ? true : h.manual ? !names.has(h.name.toLowerCase()) : !syms.has(h.symbol));
  return [...kept, ...add.filter(h => !h.div || !oldDivs.has(divKey(h)))];
}

function clean(list) {
  if (!Array.isArray(list)) return [];
  const num = x => { const n = Number(x); return isFinite(n) && n >= 0 ? n : 0; };
  const str = (x, n = 80) => String(x ?? "").slice(0, n);
  const date = x => /^\d{4}-\d{2}-\d{2}$/.test(x || "") ? x : "";
  return list.slice(0, 500).map(h => {
    if (h.div) return { div: true, symbol: str(h.symbol, 20).toUpperCase(), date: date(h.date), bonus: num(h.bonus), cash: num(h.cash), reinvestQty: num(h.reinvestQty), reinvestPrice: num(h.reinvestPrice) };
    if (h.manual) return { manual: true, name: str(h.name), invested: num(h.invested), value: num(h.value), currency: str(h.currency, 3).toUpperCase() || "USD", date: date(h.date), category: str(h.category, 20) || "Other" };
    const row = { symbol: str(h.symbol, 20).toUpperCase(), qty: num(h.qty), cost: num(h.cost), date: date(h.date) };
    if (h.unit === "g") row.unit = "g"; // gold/silver held in grams
    return row;
  }).filter(h => h.div ? h.symbol : h.manual ? h.name : h.symbol && h.qty > 0);
}

// ---------- crypto helpers ----------
const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64urlDecode = s => b64d(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));

/* payload = base64(JSON {k: RSA-OAEP-SHA256(aesKey), iv, c: AES-GCM(text)}) */
async function decrypt(payload, pem) {
  const p = JSON.parse(new TextDecoder().decode(b64d(payload)));
  const der = b64d(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""));
  const priv = await crypto.subtle.importKey("pkcs8", der, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
  const raw = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, priv, b64d(p.k));
  const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64d(p.iv) }, aes, b64d(p.c));
  return new TextDecoder().decode(plain);
}

let jwksCache = null;
async function verifyGithubToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw httpError(401, "missing GitHub token");
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
  const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  if (header.alg !== "RS256") throw httpError(401, "bad token");
  if (!jwksCache || Date.now() - jwksCache.at > 3600_000) {
    const r = await fetch(`${GITHUB_ISSUER}/.well-known/jwks`);
    jwksCache = { at: Date.now(), keys: (await r.json()).keys };
  }
  const jwk = jwksCache.keys.find(k => k.kid === header.kid);
  if (!jwk) throw httpError(401, "unknown token key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  const now = Date.now() / 1000;
  if (!ok || claims.iss !== GITHUB_ISSUER || claims.aud !== ADMIN_AUDIENCE || claims.exp < now || (claims.nbf && claims.nbf > now + 60)
    || claims.repository !== "Xormad/porto" || claims.job_workflow_ref !== ADMIN_WORKFLOW)
    throw httpError(403, "token not accepted");
}

async function sha256hex(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function readJson(request) {
  const t = await request.text();
  if (t.length > MAX_BODY) throw httpError(413, "too large");
  try { return JSON.parse(t); } catch { throw httpError(400, "bad JSON"); }
}
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}
