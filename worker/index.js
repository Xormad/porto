// Price relay: the app asks this relay for prices, the relay asks Yahoo Finance.
// Needed because Yahoo does not allow web pages to call it directly.
// Only answers the app's own website, and only for price charts.

const ALLOWED_ORIGINS = ["https://xormad.github.io"];
const MAX_SYMBOLS = 40;
const SYMBOL_RE = /^[A-Za-z0-9.\-=^]{1,20}$/;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    const url = new URL(request.url);
    if (url.pathname !== "/prices") return json({ error: "not found" }, 404, cors);

    const symbols = [...new Set((url.searchParams.get("symbols") || "").split(",").map(s => s.trim()).filter(Boolean))];
    if (!symbols.length || symbols.length > MAX_SYMBOLS || !symbols.every(s => SYMBOL_RE.test(s)))
      return json({ error: `give 1 to ${MAX_SYMBOLS} valid symbols` }, 400, cors);
    const range = url.searchParams.get("range") === "5d" ? "5d" : "2y";

    const results = await Promise.all(symbols.map(s => fetchChart(s, range, ctx)));
    const out = { fetchedAt: new Date().toISOString(), prices: {}, errors: {} };
    results.forEach((r, i) => { if (r.error) out.errors[symbols[i]] = r.error; else out.prices[symbols[i]] = r; });
    return json(out, 200, cors);
  },
};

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

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}
