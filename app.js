"use strict";
/* Portfolio tracker. Market data comes from data/data.json (refreshed by GitHub Actions).
   Your holdings (quantities, buy prices) are stored only on this phone, in localStorage. */

const STORE_KEY = "holdings.v1";
const CFG_KEY = "github.v1";
const WORKFLOW = "update-data.yml";
const RELAY_CACHE_KEY = "relay.v1";
// The price relay on Cloudflare (filled in once it is deployed). Can be overridden in Settings.
const DEFAULT_RELAY_URL = "https://porto-relay.abdulwahabma-99.workers.dev";
// Yahoo quotes some markets in a sub-unit (e.g. Kuwait in fils). Convert to the main unit.
const SUBUNITS = { KWF: ["KWD", 1000], GBp: ["GBP", 100], GBX: ["GBP", 100], ZAc: ["ZAR", 100], ILA: ["ILS", 100] };
const MANUAL_CCYS = ["USD", "KWD", "SAR", "AED", "EUR", "GBP", "QAR", "BHD"];
// Simple test portfolio (not real holdings)
const EXAMPLE_HOLDINGS = [
  { symbol: "AAPL", qty: 10, cost: 250 },
  { symbol: "MSFT", qty: 5, cost: 420 },
  { symbol: "NBK.KW", qty: 1000, cost: 0.85 },
  { symbol: "GC=F", qty: 1, cost: 3500 },
  { symbol: "CL=F", qty: 10, cost: 75 },
  { manual: true, name: "Stake property (example)", invested: 2000, value: 2150, currency: "USD", category: "Real estate" },
  { manual: true, name: "Cash reserve (example)", invested: 1000, value: 1000, currency: "KWD", category: "Cash" },
  { div: true, symbol: "NBK.KW", date: "2026-03-15", bonus: 50, cash: 25, reinvestQty: 28, reinvestPrice: 0.88 },
];
const MANUAL_CATS = ["Real estate", "Cash", "Fixed deposit", "Other"];
const OZ_G = 31.1034768; // grams per troy ounce
const METALS = { "GC=F": "Gold", "SI=F": "Silver" };
// Display quantity: "x31.46", or grams for gold/silver
const qtyLabel = r => r.unit === "g" ? fmt(r.qty * OZ_G, (r.qty * OZ_G) % 1 ? 2 : 0) + " g" : "x" + fmt(r.qty, r.qty % 1 ? (r.qty < 10 ? 3 : 2) : 0);
// Fixed colors per category, so a category keeps its color whatever else changes
const CAT_COLORS = { "Kuwait (KSE)": "#338ced", "US stocks": "#e76624", "Real estate": "#00a888", "Commodities": "#d28e05",
  "Cash": "#e24d8b", "Fixed deposit": "#9887ef", "Other markets": "#6b6b6b", "Other": "#4a4a4a" };
function category(r) {
  if (r.manual) return r.category || "Real estate";
  if (/=F$/.test(r.symbol)) return "Commodities";
  if (/\.KW$/.test(r.symbol)) return "Kuwait (KSE)";
  if (/\.[A-Z]{1,3}$/.test(r.symbol)) return "Other markets";
  return "US stocks";
}

const state = { data: null, holdings: [], isExample: false, tab: "portfolio", detail: null, range: 260, error: null, busy: false, pRange: 63, show: "daily", newsFilter: "ALL", alloc: "cat", allocOpen: null };

// ---------- helpers ----------
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 2) => n == null || isNaN(n) ? "–" : Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const DEC3 = ["KWD", "BHD", "OMR"]; // currencies quoted to 3 decimals
const money = (n, ccy = "USD") => n == null || isNaN(n) ? "–" : (ccy === "USD" ? "$" : ccy + " ") + fmt(n, DEC3.includes(ccy) ? 3 : 2);
const signed = (n, d = 2, suffix = "%") => n == null || isNaN(n) ? "–" : (n >= 0 ? "+" : "−") + fmt(Math.abs(n), d) + suffix;
const pfmt = n => fmt(n, n != null && Math.abs(n) < 10 ? 3 : 2); // prices: 3 decimals when small
const cls = n => n == null ? "" : n >= 0 ? "up" : "down";
const safeUrl = u => typeof u === "string" && u.startsWith("https://") ? u : null;
const ago = iso => {
  if (!iso) return "";
  const t = new Date(iso); if (isNaN(t)) return "";
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
};

function loadHoldings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (Array.isArray(saved)) { state.holdings = saved; state.isExample = false; return; }
  } catch (_) {}
  // Nothing saved on this phone (first visit, or the phone cleared the app's data).
  // Real holdings live in private storage, so show an empty portfolio with a hint instead of made-up ones.
  state.holdings = [];
  state.isExample = false;
  state.noLocal = true;
}
function saveHoldings() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state.holdings));
  state.isExample = false;
  syncPush();
}

// ---------- private sync (holdings stored on your Cloudflare, locked with your app key) ----------
const SYNC_KEY = "sync.v1";
const getSyncKey = () => localStorage.getItem(SYNC_KEY) || "";
function syncHeaders() { return { Authorization: "Bearer " + getSyncKey(), "Content-Type": "application/json" }; }
async function syncPull() {
  if (!getSyncKey()) return false;
  try {
    const res = await fetch(getCfg().relay + "/portfolio", { headers: syncHeaders(), cache: "no-store" });
    if (res.status === 401) { state.syncError = "Sync key not accepted. Open the setup link again."; return false; }
    if (!res.ok) throw new Error("HTTP " + res.status);
    const doc = await res.json();
    state.syncError = null; state.syncedAt = doc.updatedAt || null;
    if (Array.isArray(doc.holdings)) {
      state.holdings = doc.holdings; state.isExample = false;
      localStorage.setItem(STORE_KEY, JSON.stringify(doc.holdings));
      if (doc.plan) localStorage.setItem(PLAN_KEY, JSON.stringify(doc.plan));
      return true;
    }
    // Storage empty: upload what this phone has, but never the test portfolio or an empty list.
    if (!state.isExample && !state.noLocal && state.holdings.length) syncPush();
  } catch (e) { state.syncError = "Sync failed (" + e.message + "). Using the copy on this phone."; }
  return false;
}
async function syncPush() {
  if (!getSyncKey()) return;
  try {
    const plan = getPlan();
    const res = await fetch(getCfg().relay + "/portfolio", { method: "PUT", headers: syncHeaders(),
      body: JSON.stringify({ holdings: state.holdings, plan: plan.example ? null : plan }) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    state.syncedAt = (await res.json()).updatedAt; state.syncError = null;
  } catch (e) { state.syncError = "Couldn't save to sync (" + e.message + "). Saved on this phone; will retry next save."; }
}
/* Turn on sync with a code copied from another device. Checks the code first, then loads the stored
   holdings over whatever this device has (never uploads this device's copy). */
async function connectSync(code) {
  code = (code || "").trim().replace(/^.*key=/, "");
  if (!/^[A-Za-z0-9_-]{20,}$/.test(code)) { setStatus("That doesn't look like a sync code. Copy it again from Settings in Safari.", "err"); return; }
  setStatus("Connecting…");
  try {
    const res = await fetch(getCfg().relay + "/portfolio", { headers: { Authorization: "Bearer " + code }, cache: "no-store" });
    if (res.status === 401) { setStatus("Code not accepted. Copy it again from Settings in Safari.", "err"); return; }
    if (!res.ok) throw new Error("HTTP " + res.status);
    const doc = await res.json();
    localStorage.setItem(SYNC_KEY, code);
    state.syncError = null; state.syncedAt = doc.updatedAt || null;
    if (Array.isArray(doc.holdings)) {
      state.holdings = doc.holdings; state.isExample = false; state.noLocal = false;
      localStorage.setItem(STORE_KEY, JSON.stringify(doc.holdings));
      if (doc.plan) localStorage.setItem(PLAN_KEY, JSON.stringify(doc.plan));
    }
    state.tab = "portfolio"; render(); window.scrollTo(0, 0);
    setStatus(`Connected. Loaded ${state.holdings.length} holdings. Getting latest prices…`, "ok");
    updatePrices();
  } catch (e) { setStatus("Couldn't connect (" + e.message + "). Check your internet and try again.", "err"); }
}

/* Same merge rule as the storage: a stock's rows are replaced, manual assets matched by name, new dividends added. */
function mergeHoldings(oldList, add) {
  const syms = new Set(add.filter(h => !h.manual && !h.div).map(h => h.symbol));
  const names = new Set(add.filter(h => h.manual).map(h => h.name.toLowerCase()));
  const divKey = h => [h.symbol, h.date, h.bonus, h.cash, h.reinvestQty, h.reinvestPrice].join("|");
  const oldDivs = new Set(oldList.filter(h => h.div).map(divKey));
  const kept = oldList.filter(h => h.div ? true : h.manual ? !names.has(h.name.toLowerCase()) : !syms.has(h.symbol));
  return [...kept, ...add.filter(h => !h.div || !oldDivs.has(divKey(h)))];
}

// ---------- GitHub settings (for the Update button) ----------
function guessRepo() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/);
  const path = location.pathname.split("/").filter(Boolean)[0];
  return m ? (path && !path.includes(".") ? `${m[1]}/${path}` : `${m[1]}/${m[1]}.github.io`) : "";
}
function getCfg() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch (_) {}
  return { repo: c.repo || guessRepo(), token: c.token || "", relay: (c.relay || DEFAULT_RELAY_URL).replace(/\/+$/, "") };
}
function setStatus(text, kind) {
  const el = $("#status");
  el.hidden = !text; el.textContent = text || ""; el.className = "status" + (kind ? " " + kind : "");
}
// Today's date on this phone, as YYYY-MM-DD
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchDataFromRepo(cfg) {
  const res = await fetch(`https://api.github.com/repos/${cfg.repo}/contents/data/data.json?t=${Date.now()}`, {
    headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github.raw+json" }, cache: "no-store" });
  if (!res.ok) throw new Error("GitHub said " + res.status);
  return res.json();
}

/* Update button: asks GitHub to fetch fresh prices now, waits for them, then shows them. */
async function updatePrices() {
  if (state.busy) return;
  const cfg = getCfg();
  const btn = $("#refresh");
  state.busy = true; btn.disabled = true;
  try {
    if (cfg.relay) {
      setStatus("Getting latest prices…");
      try {
        const n = await fetchFromRelay(cfg.relay);
        setStatus(`Updated ${n} prices just now.`, "ok");
        setTimeout(() => setStatus(""), 5000);
        return;
      } catch (e) {
        if (!cfg.token) throw e;
        setStatus("Fast update failed (" + e.message + "). Trying the slower way…");
      }
    }
    if (!cfg.token || !cfg.repo) {
      setStatus("Loading latest saved prices…");
      await loadData(); render();
      setStatus(state.error ? state.error : `Showing saved prices (as of ${lastClose()}). To fetch fresh prices on demand, add your GitHub key in Settings.`, state.error ? "err" : "");
      return;
    }
    const before = state.data?.updatedAt;
    setStatus("Asking for fresh prices… this takes about 1 to 2 minutes.");
    const res = await fetch(`https://api.github.com/repos/${cfg.repo}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: "POST", body: JSON.stringify({ ref: "main" }),
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github+json" } });
    if (res.status !== 204) throw new Error(res.status === 401 || res.status === 403 || res.status === 404
      ? "GitHub refused the request. Check the repo name and key in Settings." : "GitHub said " + res.status);
    const t0 = Date.now();
    while (Date.now() - t0 < 5 * 60000) {
      await sleep(10000);
      setStatus(`Fetching fresh prices… ${Math.round((Date.now() - t0) / 1000)}s`);
      try {
        const d = await fetchDataFromRepo(cfg);
        if (d.updatedAt && d.updatedAt !== before) {
          setData(d); state.error = null; render();
          setStatus(`Updated. Prices as of ${lastClose()}.`, "ok");
          setTimeout(() => setStatus(""), 6000);
          return;
        }
      } catch (_) { /* keep waiting */ }
    }
    throw new Error("Still not done after 5 minutes. Try again later.");
  } catch (e) {
    setStatus("Update failed: " + e.message, "err");
  } finally {
    state.busy = false; btn.disabled = false;
  }
}
function lastClose() {
  const d = Object.values(state.data?.assets || {}).map(a => a.asOf).sort().pop();
  return d || "unknown date";
}

/* Fresh prices for every holding (and the exchange rates they need) from the relay. */
async function fetchFromRelay(relay) {
  const syms = [...new Set(state.holdings.filter(h => !h.manual && h.symbol).map(h => h.symbol))]; // includes dividend rows' symbols
  if (!syms.length) throw new Error("no holdings to update");
  const ccys = new Set(state.holdings.filter(h => h.manual).map(h => h.currency));
  syms.forEach(s => { const a = state.data?.assets?.[s]; if (a?.currency) ccys.add(a.currency); });
  const fxSyms = [...ccys].filter(c => c && c !== "USD").map(c => c + "USD=X");
  const res = await fetch(`${relay}/prices?symbols=${encodeURIComponent([...syms, ...fxSyms].join(","))}`, { cache: "no-store" });
  if (!res.ok) throw new Error("relay said " + res.status);
  const body = await res.json();
  const got = Object.keys(body.prices || {});
  if (!got.length) throw new Error(Object.values(body.errors || {})[0] || "no prices returned");
  localStorage.setItem(RELAY_CACHE_KEY, JSON.stringify(body));
  applyRelay(body);
  render();
  return got.filter(s => !s.endsWith("=X")).length;
}

/* Merge relay prices into the data. Keeps news and company info from the nightly data. */
function applyRelay(body) {
  if (!state.data || !body?.prices) return;
  if (state.data.updatedAt && body.fetchedAt && body.fetchedAt < state.data.updatedAt) return; // nightly data is newer
  const raw = state.raw;
  for (const [sym, p] of Object.entries(body.prices)) {
    let ccy = p.currency || "USD", factor = 1;
    if (SUBUNITS[ccy]) [ccy, factor] = SUBUNITS[ccy];
    const close = p.close.map(v => v == null ? null : v / factor);
    if (sym.endsWith("USD=X")) { raw.fx[sym.slice(0, -5)] = close[close.length - 1]; continue; }
    const old = raw.assets[sym] || { symbol: sym, name: p.name, type: "stock", news: [] };
    raw.assets[sym] = { ...old, currency: ccy, history: { dates: p.dates, close }, stale: false, live: body.fetchedAt };
  }
  raw.pricesAt = body.fetchedAt;
  setData(raw);
}

function setData(raw) {
  state.raw = raw;
  const assets = {};
  for (const [k, a] of Object.entries(raw.assets || {})) {
    try { assets[k] = a.history ? Analysis.enrich(a) : a; } catch (e) { console.error(k, e); }
  }
  state.data = { ...raw, assets };
}

async function loadData() {
  try {
    const res = await fetch("data/data.json?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    setData(await res.json());
    try { applyRelay(JSON.parse(localStorage.getItem(RELAY_CACHE_KEY))); } catch (_) {}
    state.error = null;
  } catch (e) {
    state.error = "Could not load market data (" + e.message + ").";
  }
}

// ---------- portfolio math ----------
function positions() {
  const assets = state.data?.assets || {};
  const fx = state.data?.fx || { USD: 1 };
  // Several purchases of the same symbol become one holding with a weighted average price.
  const groups = new Map(), list = [];
  const group = sym => {
    let g = groups.get(sym);
    if (!g) { g = { symbol: sym, qty: 0, costSum: 0, buyQty: 0, buyCost: 0, lots: [], divs: [], divCash: 0, bonus: 0 }; groups.set(sym, g); list.push(g); }
    return g;
  };
  state.holdings.forEach(h => {
    if (h.div) {
      if (!h.symbol) return;
      // Dividend: bonus shares are free, cash received lowers your cost, shares bought with that cash are added.
      const g = group(h.symbol), rq = h.reinvestQty || 0, inv = rq * (h.reinvestPrice || 0) - (h.cash || 0);
      g.qty += (h.bonus || 0) + rq; g.costSum += inv; g.divCash += h.cash || 0; g.bonus += h.bonus || 0;
      g.divs.push(h); g.lots.push({ qty: (h.bonus || 0) + rq, cost: h.reinvestPrice || 0, inv, date: h.date || "" });
      return;
    }
    if (h.manual || !h.symbol) { list.push(h); return; }
    const g = group(h.symbol);
    // Gold/silver entered in grams: futures are priced per troy ounce, so convert grams to ounces.
    const q = h.unit === "g" ? h.qty / OZ_G : h.qty, c = h.unit === "g" ? h.cost * OZ_G : h.cost;
    if (h.unit === "g") g.unit = "g";
    g.qty += q; g.costSum += q * c; g.buyQty += q; g.buyCost += q * c;
    g.lots.push({ qty: q, cost: c, inv: q * c, date: h.date || "" });
  });
  list.forEach(g => { if (g.lots) { g.cost = g.qty ? g.costSum / g.qty : 0; g.origCost = g.buyQty ? g.buyCost / g.buyQty : null; } });
  const rows = list.map(h => {
    if (h.manual) {
      const rate = fx[h.currency] ?? null;
      return { ...h, value: h.value, costTotal: h.invested, valueUsd: rate ? h.value * rate : null, costUsd: rate ? h.invested * rate : null,
        dayUsd: 0, pl: h.value - h.invested, plPct: h.invested ? (h.value / h.invested - 1) * 100 : null };
    }
    const a = assets[h.symbol];
    if (a && !a.history) return { ...h, missing: true };
    if (!a) return { ...h, missing: true };
    const rate = fx[a.currency] ?? null;
    const value = a.price * h.qty;
    const costTotal = h.cost * h.qty;
    const valueUsd = rate ? value * rate : null;
    const dayUsd = rate && a.prevClose ? (a.price - a.prevClose) * h.qty * rate : null;
    return { ...h, a, value, costTotal, valueUsd, costUsd: rate ? costTotal * rate : null, dayUsd,
      pl: value - costTotal, plPct: costTotal ? (value / costTotal - 1) * 100 : null };
  });
  const totalUsd = rows.reduce((s, r) => s + (r.valueUsd || 0), 0);
  rows.forEach(r => { r.weight = totalUsd && r.valueUsd ? r.valueUsd / totalUsd * 100 : null; });
  const costUsd = rows.reduce((s, r) => s + (r.costUsd || 0), 0);
  const dayUsd = rows.reduce((s, r) => s + (r.dayUsd || 0), 0);
  return { rows, totalUsd, costUsd, dayUsd, plUsd: totalUsd - costUsd,
    plPct: costUsd ? (totalUsd / costUsd - 1) * 100 : null,
    dayPct: totalUsd - dayUsd ? dayUsd / (totalUsd - dayUsd) * 100 : null };
}

/* Advice for your specific position: combines the market signal with your numbers. */
function positionAdvice(r) {
  const s = r.a.signal, out = [];
  if (r.weight != null && r.weight > 25)
    out.push(`This is ${fmt(r.weight, 1)}% of your portfolio. A common rule of thumb is to keep one holding under 20 to 25% so one bad event can't sink you. Consider trimming.`);
  if (s.action === "SELL") {
    out.push(r.pl >= 0
      ? `The trend score is ${s.score} of ±${s.max} (bearish) and you are up ${fmt(r.plPct, 1)}%. Consider taking some profit.`
      : `The trend score is ${s.score} of ±${s.max} (bearish) and you are down ${fmt(Math.abs(r.plPct), 1)}%. Decide on an exit level now (for example below the 52-week low of ${pfmt(r.a.indicators.low52w)}) rather than hoping.`);
  } else if (s.action === "BUY") {
    out.push(r.weight != null && r.weight > 25
      ? `The trend score is ${s.score} of +${s.max} (bullish), but you already hold a large share, so adding raises your risk.`
      : `The trend score is ${s.score} of +${s.max} (bullish). The data supports holding or adding.`);
    if (r.a.indicators.rsi14 > 70) out.push(`RSI is ${fmt(r.a.indicators.rsi14, 0)} (overbought). Buying in smaller pieces over time may get a better average price.`);
  } else if (s.action === "HOLD") {
    out.push(`The trend score is ${s.score} of ±${s.max}: mixed signals. No strong reason to buy more or sell based on these numbers.`);
  }
  return out;
}

// ---------- rendering ----------
function setHeader(title, back) {
  $("#title").textContent = title;
  $("#back").hidden = !back;
  const u = [state.data?.updatedAt, state.data?.pricesAt].filter(Boolean).sort().pop();
  $("#updated").textContent = u ? "Updated " + ago(u) : "";
}

function banners() {
  let h = "";
  if (state.error) h += `<div class="banner err">${esc(state.error)}</div>`;
  if (state.syncError) h += `<div class="banner err">${esc(state.syncError)}</div>`;
  if (!getSyncKey() && !state.isExample) h += `<div class="banner"><b>Private sync is off here.</b> Your holdings are safe in your private storage. Paste your sync code in Settings to load them. <button class="btn ghost" id="go-settings" style="margin-top:8px;display:block">Open Settings</button></div>`;
  if (state.isExample) h += `<div class="banner"><b>TEST PORTFOLIO.</b> Made-up quantities and buy prices for testing. Prices are real. Enter your own under <b>My holdings</b> when ready.</div>`;
  const errs = Object.keys(state.data?.errors || {});
  if (errs.length) h += `<div class="banner">Latest update failed for: ${esc(errs.join(", "))}. Showing older data for those.</div>`;
  return h;
}

function badge(action) {
  const icon = { BUY: "▲", SELL: "▼", HOLD: "■" }[action];
  return `<span class="badge ${icon ? action : "NA"}">${icon || ""} ${esc(action)}</span>`;
}

// ---------- portfolio history (for the big chart) ----------
/* Value of today's holdings over time, using each asset's daily closes and today's exchange rates. */
function portfolioSeries(p) {
  const fx = state.data?.fx || { USD: 1 };
  const rows = p.rows.filter(r => !r.manual && !r.missing && r.a?.history && fx[r.a.currency] != null);
  const manual = p.rows.filter(r => r.manual && r.valueUsd != null);
  if (!rows.length) return null;
  // Start where every holding WITHOUT a purchase date has prices; dated purchases join on their date.
  const undated = rows.filter(r => r.lots.some(l => !l.date));
  const firstDates = (undated.length ? undated : rows).map(r => r.a.history.dates[0]).sort();
  const start = firstDates[firstDates.length - 1];
  const dates = [...new Set(rows.flatMap(r => r.a.history.dates))].filter(d => d >= start).sort();
  const maps = rows.map(r => { const m = new Map(); r.a.history.dates.forEach((d, i) => m.set(d, r.a.history.close[i])); return m; });
  const lastVal = rows.map(() => null);
  const values = [], invested = []; // invested = money put in so far (cost basis), to separate gains from new money
  dates.forEach(d => {
    let v = 0, inv = 0;
    rows.forEach((r, i) => {
      const c = maps[i].get(d); if (c != null) lastVal[i] = c;
      const rate = fx[r.a.currency];
      r.lots.forEach(l => { if (!l.date || l.date <= d) { v += (lastVal[i] ?? l.cost) * l.qty * rate; inv += l.inv * rate; } });
    });
    manual.forEach(m => { if (!m.date || m.date <= d) { v += m.valueUsd; inv += m.costUsd || 0; } });
    values.push(v); invested.push(inv);
  });
  return { dates, values, invested };
}

/* Gain between two points, not counting money added in between. */
function gainBetween(s, i0, i1) {
  const added = s.invested[i1] - s.invested[i0];
  const gain = s.values[i1] - s.values[i0] - added;
  const base = s.values[i0] + added;
  return { gain, pct: base ? gain / base * 100 : null };
}

const RANGES = [[5, "1W"], [21, "1M"], [63, "3M"], [126, "6M"], [252, "1Y"], [9999, "ALL"]];

/* Area chart with a touch crosshair. el: container, dates/values: arrays. */
function drawArea(el, dates, values, fmtVal, invested) {
  const n = values.length; if (n < 2) { el.innerHTML = ""; return; }
  const inv = invested || values.map(() => 0);
  const gainTo = i => { const add = inv[i] - inv[0], base = values[0] + add; return base ? (values[i] - values[0] - add) / base * 100 : 0; };
  const up = gainTo(n - 1) >= 0;
  const col = up ? "var(--good)" : "var(--bad)";
  let lo = Math.min(...values), hi = Math.max(...values); const pad = (hi - lo) * 0.08 || hi * 0.01 || 1; lo -= pad; hi += pad;
  const W = 360, H = 170, T = 6, B = 6;
  const x = i => W * i / (n - 1), y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const line = values.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1)).join("");
  const gid = "g" + Math.random().toString(36).slice(2, 7);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="area" role="img" aria-label="Portfolio value chart">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    <line x1="0" x2="${W}" y1="${y(values[0])}" y2="${y(values[0])}" stroke="var(--text-2)" stroke-width="1" stroke-dasharray="2 4" vector-effect="non-scaling-stroke" opacity=".5"/>
    <path d="${line}L${W},${H}L0,${H}Z" fill="url(#${gid})"/>
    <path d="${line}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    <line class="xh" y1="0" y2="${H}" stroke="var(--text-2)" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"/>
  </svg><div class="dot" hidden></div><div class="tip"></div>`;
  const svg = el.querySelector("svg"), xh = el.querySelector(".xh"), tip = el.querySelector(".tip"), dot = el.querySelector(".dot");
  const move = ev => {
    const pt = ev.touches ? ev.touches[0] : ev, r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round((pt.clientX - r.left) / r.width * (n - 1))));
    xh.setAttribute("x1", x(i)); xh.setAttribute("x2", x(i)); xh.setAttribute("visibility", "visible");
    const px = x(i) / W * r.width, py = y(values[i]) / H * r.height;
    dot.hidden = false; dot.style.left = px + "px"; dot.style.top = py + "px"; dot.style.background = col;
    const chg = gainTo(i);
    tip.innerHTML = `<b>${esc(fmtVal(values[i]))}</b> <span class="${cls(chg)}">${signed(chg)}</span><br><span class="muted">${esc(dates[i])}</span>`;
    tip.style.display = "block";
    tip.style.left = Math.max(0, Math.min(r.width - tip.offsetWidth, px - tip.offsetWidth / 2)) + "px";
  };
  const hide = () => { xh.setAttribute("visibility", "hidden"); tip.style.display = "none"; dot.hidden = true; };
  svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move); svg.addEventListener("pointerleave", hide);
  svg.addEventListener("touchmove", move, { passive: true }); svg.addEventListener("touchend", hide);
}

const AVATAR_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
// Icons for commodities and manual categories (simple inline drawings)
const ICONS = {
  "GC=F": '<svg viewBox="0 0 24 24"><path d="M3 18h8l-1.5-5h-5zM13 18h8l-1.5-5h-5zM8 11.5h8L14.5 6.5h-5z" fill="#f5c542" stroke="#b8860b" stroke-width=".8"/></svg>',
  "SI=F": '<svg viewBox="0 0 24 24"><path d="M3 18h8l-1.5-5h-5zM13 18h8l-1.5-5h-5zM8 11.5h8L14.5 6.5h-5z" fill="#d9d9d9" stroke="#8a8a8a" stroke-width=".8"/></svg>',
  "CL=F": '<svg viewBox="0 0 24 24"><path d="M12 3c3 4.5 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 3-6.5 6-11z" fill="#1d1d1d" stroke="#e7e7e7" stroke-width="1.2"/></svg>',
  "Real estate": '<svg viewBox="0 0 24 24"><path d="M3 11l9-7 9 7v9h-6v-6H9v6H3z" fill="#fff"/></svg>',
  "Cash": '<svg viewBox="0 0 24 24"><rect x="2.5" y="6.5" width="19" height="11" rx="2" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="12" cy="12" r="2.6" fill="#fff"/></svg>',
  "Fixed deposit": '<svg viewBox="0 0 24 24"><path d="M3 9l9-5 9 5zM5 10h2v7H5zM11 10h2v7h-2zM17 10h2v7h-2zM3 18h18v2H3z" fill="#fff"/></svg>',
  "Other": '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="2" fill="#fff"/><circle cx="12" cy="12" r="2" fill="#fff"/><circle cx="18" cy="12" r="2" fill="#fff"/></svg>',
};
const NO_LOGO = /(=|\^)/; // futures, indexes, FX: no company logo
function avatar(label, key, cat) {
  let h = 0; for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const icon = ICONS[key] || (cat && ICONS[cat]);
  if (icon) return `<span class="avatar icon" style="background:${cat ? CAT_COLORS[cat] : "#2a2b2f"}">${icon}</span>`;
  const txt = label.replace(/[=^].*$/, "").replace(/\..*$/, "").slice(0, 4);
  // Company logo (falls back to the colored letters if the logo can't load)
  const logo = !NO_LOGO.test(key) && /^[A-Z0-9.\-]+$/.test(key)
    ? `<img class="logo" src="${getCfg().relay}/logo?s=${encodeURIComponent(key)}" alt="" loading="lazy" crossorigin="anonymous">` : "";
  return `<span class="avatar" style="background:${AVATAR_COLORS[h % AVATAR_COLORS.length]}">${esc(txt)}${logo}</span>`;
}
function displaySym(r) { return r.manual ? r.name : ({ "GC=F": "GOLD", "CL=F": "OIL", "SI=F": "SILVER" })[r.symbol] || r.symbol.replace(/\.KW$/, ""); }

// Allocation donut: top 5 holdings + Other (a donut with many slices is unreadable)
const DONUT_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#9887ef"];
function donutByAsset(rows) {
  const items = rows.filter(r => r.weight).sort((a, b) => b.weight - a.weight);
  const k = items.length <= 6 ? 6 : 5; // donut shows up to 6 slices, the rest as Other
  const slices = items.slice(0, k).map((r, i) => ({ label: displaySym(r), w: r.weight, c: DONUT_COLORS[i] }));
  const rest = items.slice(k).reduce((s, r) => s + r.weight, 0);
  if (rest > 0) slices.push({ label: "Other", w: rest, c: "#6b6b6b" });
  const total = rows.reduce((s, r) => s + (r.valueUsd || 0), 0);
  const list = items.map((r, i) => `<div class="al-row ${r.manual ? "" : "holding"}" ${r.manual ? "" : `data-sym="${esc(r.symbol)}"`}>
      <i style="background:${i < k ? DONUT_COLORS[i] : "#6b6b6b"}"></i>${avatar(displaySym(r), r.symbol || r.name, r.manual ? category(r) : null)}
      <span class="al-name">${esc(displaySym(r))}<small>${esc(category(r))}</small></span>
      <span class="al-val num"><b>${money(r.valueUsd)}</b><small>${fmt(r.weight, 1)}%</small></span></div>`).join("");
  return donut(slices, money(total, "USD").replace(/\.\d+$/, ""), "total") + `<div class="al-list">${list}</div>`;
}
function catTotals(rows) {
  const by = {};
  rows.filter(r => r.valueUsd).forEach(r => { const c = category(r); (by[c] ||= { usd: 0, rows: [] }); by[c].usd += r.valueUsd; by[c].rows.push(r); });
  return by;
}
function donutByCategory(rows) {
  const by = catTotals(rows), total = Object.values(by).reduce((s, c) => s + c.usd, 0);
  const cats = Object.entries(by).sort((a, b) => b[1].usd - a[1].usd);
  const slices = cats.map(([label, c]) => ({ label, w: c.usd / total * 100, c: CAT_COLORS[label] || "#6b6b6b" }));
  const list = cats.map(([label, c]) => {
    const open = state.allocOpen === label;
    return `<div class="al-row cat" data-cat="${esc(label)}"><i style="background:${CAT_COLORS[label] || "#6b6b6b"}"></i>
        <span class="al-name">${esc(label)}<small>${c.rows.length} holding${c.rows.length > 1 ? "s" : ""} ${open ? "▴" : "▾"}</small></span>
        <span class="al-val num"><b>${money(c.usd)}</b><small>${fmt(c.usd / total * 100, 1)}%</small></span></div>
      ${open ? `<div class="al-sub">${c.rows.sort((a, b) => b.valueUsd - a.valueUsd).map(r => `<div class="al-row sub ${r.manual ? "" : "holding"}" ${r.manual ? "" : `data-sym="${esc(r.symbol)}"`}>
        ${avatar(displaySym(r), r.symbol || r.name, r.manual ? category(r) : null)}<span class="al-name">${esc(displaySym(r))}<small>${esc(r.manual ? money(r.value, r.currency) : fmt(r.qty, r.qty % 1 ? 4 : 0) + " × " + money(r.a.price, r.a.currency))}</small></span>
        <span class="al-val num"><b>${money(r.valueUsd)}</b><small>${fmt(r.valueUsd / c.usd * 100, 1)}% of ${esc(label)}</small></span></div>`).join("")}</div>` : ""}`;
  }).join("");
  return donut(slices, money(total).replace(/\.\d+$/, ""), "total") + `<div class="al-list">${list}</div>`;
}
function donut(top, centerN, centerL) {
  const R = 42, C = 2 * Math.PI * R; let off = 0;
  const arcs = top.map(t => {
    const len = C * t.w / 100, gap = top.length > 1 ? 2 : 0;
    const s = `<circle r="${R}" cx="60" cy="60" fill="none" stroke="${t.c}" stroke-width="16" stroke-dasharray="${Math.max(len - gap, 0)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 60 60)"><title>${esc(t.label)} ${fmt(t.w, 1)}%</title></circle>`;
    off += len; return s;
  }).join("");
  return `<div class="donut-center"><svg viewBox="0 0 120 120" class="donut big" role="img" aria-label="Allocation">${arcs}
      <text x="60" y="58" text-anchor="middle" class="donut-n">${esc(centerN)}</text><text x="60" y="72" text-anchor="middle" class="donut-l">${esc(centerL)}</text></svg></div>`;
}

// ---------- Plan vs actual ----------
const PLAN_KEY = "plan.v1";
const PLAN_CATS = ["Kuwait (KSE)", "US stocks", "Commodities", "Real estate", "Cash", "Fixed deposit", "Other markets"];
// Example plan (a guess until you enter your own)
const EXAMPLE_PLAN = { example: true, targets: { "Kuwait (KSE)": 30, "US stocks": 30, "Commodities": 10, "Real estate": 10, "Cash": 15, "Fixed deposit": 5, "Other markets": 0 }, monthly: 500, tolerance: 5 };
function getPlan() { try { return JSON.parse(localStorage.getItem(PLAN_KEY)) || EXAMPLE_PLAN; } catch (_) { return EXAMPLE_PLAN; } }

/* Compare actual allocation to the plan and work out what to do. All amounts in USD. */
function planAnalysis(p, plan) {
  const by = catTotals(p.rows), total = p.totalUsd || 0;
  const cats = PLAN_CATS.filter(c => (plan.targets[c] || 0) > 0 || by[c]);
  const rows = cats.map(c => {
    const actualUsd = by[c]?.usd || 0, target = plan.targets[c] || 0;
    const actual = total ? actualUsd / total * 100 : 0, targetUsd = total * target / 100;
    return { cat: c, target, actual, diff: actual - target, actualUsd, targetUsd, gapUsd: targetUsd - actualUsd, holdings: by[c]?.rows || [] };
  });
  const tol = plan.tolerance ?? 5;
  const off = rows.filter(r => Math.abs(r.diff) > tol).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  // Next contribution: fill the biggest gaps first, in proportion to how far below target each category is
  const M = plan.monthly || 0, under = rows.filter(r => r.gapUsd > 0);
  const underSum = under.reduce((s, r) => s + r.gapUsd, 0);
  const split = under.map(r => ({ cat: r.cat, usd: underSum ? Math.min(r.gapUsd, M * r.gapUsd / underSum) : 0 })).filter(x => x.usd >= 1);
  // Months until on target using only new money (no selling). Approximate: total money grows by M each month.
  let months = null;
  if (M > 0 && off.length) {
    for (let m = 1; m <= 240; m++) {
      const T = total + M * m;
      const overOk = rows.every(r => r.actualUsd <= T * (r.target + tol) / 100); // overweights shrink as the total grows
      const need = rows.reduce((s, r) => s + Math.max(0, T * (r.target - tol) / 100 - r.actualUsd), 0); // money underweights need
      if (overOk && need <= M * m) { months = m; break; }
    }
  }
  const sumTargets = PLAN_CATS.reduce((s, c) => s + (plan.targets[c] || 0), 0);
  return { rows, off, split, months, total, tol, sumTargets };
}

/* Best holdings to buy in an underweight category / trim in an overweight one, using the signals. */
function picks(r, mode) {
  const order = mode === "buy" ? { BUY: 0, HOLD: 1, "NOT ENOUGH DATA": 2, SELL: 3 } : { SELL: 0, HOLD: 1, "NOT ENOUGH DATA": 2, BUY: 3 };
  const list = r.holdings.filter(h => !h.manual && h.a?.signal).sort((a, b) => (order[a.a.signal.action] - order[b.a.signal.action]) || (mode === "buy" ? (a.weight - b.weight) : (b.weight - a.weight)));
  if (mode === "buy") return list.filter(h => h.a.signal.action !== "SELL").slice(0, 2);
  return list.slice(0, 2);
}

function renderPlan() {
  setHeader("Plan", false);
  if (!state.data) return banners() + `<div class="card muted">Loading…</div>`;
  const plan = getPlan(), p = positions(), A = planAnalysis(p, plan);
  let h = banners();
  if (plan.example) h += `<div class="banner"><b>EXAMPLE PLAN.</b> These targets are placeholders. Set your own below and tap Save plan.</div>`;
  if (Math.abs(A.sumTargets - 100) > 0.01) h += `<div class="banner err">Your targets add up to ${fmt(A.sumTargets, 1)}%, not 100%. Results below are off until you fix them.</div>`;

  // headline
  const onTrack = !A.off.length;
  h += `<section class="plan-head ${onTrack ? "ok" : "bad"}"><div class="ph-icon">${onTrack ? "✓" : "!"}</div>
    <div><div class="ph-title">${onTrack ? "On plan" : `${A.off.length} categor${A.off.length > 1 ? "ies" : "y"} off plan`}</div>
    <div class="small muted">Tolerance ±${fmt(A.tol, 0)} pts · portfolio ${money(A.total)}</div></div></section>`;

  // allocation (moved here from the Portfolio tab)
  if (p.rows.some(r => r.weight)) h += `<div class="sec-row"><h2 class="sec">Allocation</h2><div class="seg small-seg">${[["cat", "Category"], ["asset", "Asset"]].map(([k, l]) => `<button data-alloc="${k}" class="${state.alloc === k ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <div class="card">${state.alloc === "asset" ? donutByAsset(p.rows) : donutByCategory(p.rows)}</div>`;

  // target vs actual bars
  const max = Math.max(...A.rows.map(r => Math.max(r.actual, r.target)), 1);
  h += `<h2 class="sec">Plan vs actual</h2><div class="card">${A.rows.map(r => {
    const flag = Math.abs(r.diff) > A.tol;
    return `<div class="pv-row"><div class="pv-top"><span><i style="background:${CAT_COLORS[r.cat]}"></i>${esc(r.cat)}</span>
        <span class="num ${flag ? (r.diff > 0 ? "warn" : "down") : "muted"}">${r.diff >= 0 ? "+" : "−"}${fmt(Math.abs(r.diff), 1)} pts</span></div>
      <div class="pv-bar"><span class="pv-act" style="width:${r.actual / max * 100}%;background:${CAT_COLORS[r.cat]}"></span><span class="pv-tgt" style="left:${r.target / max * 100}%"></span></div>
      <div class="pv-sub num small muted"><span>Actual ${fmt(r.actual, 1)}% · ${money(r.actualUsd)}</span><span>Target ${fmt(r.target, 1)}% · ${money(r.targetUsd)}</span></div></div>`;
  }).join("")}<p class="note" style="margin:8px 0 0">Bar = actual. White line = target.</p></div>`;

  // report
  h += `<h2 class="sec">Report</h2><div class="card report">`;
  if (onTrack) h += `<p>Every category is within ±${fmt(A.tol, 0)} pts of target. No action needed.</p>`;
  else h += `<ul class="tight">${A.off.map(r => `<li><b>${esc(r.cat)}</b> is ${r.diff > 0 ? "over" : "under"} target by <b>${fmt(Math.abs(r.diff), 1)} pts</b> (${money(Math.abs(r.gapUsd))} ${r.diff > 0 ? "too much" : "short"}).</li>`).join("")}</ul>`;
  h += `</div>`;

  // recommendations
  h += `<h2 class="sec">What to do</h2><div class="card report">`;
  if (A.split.length && plan.monthly) {
    h += `<h3 style="margin-top:0">Next ${money(plan.monthly)} you invest</h3><ul class="tight">${A.split.map(x => {
      const r = A.rows.find(y => y.cat === x.cat), pk = picks(r, "buy");
      return `<li>Put <b>${money(x.usd)}</b> into <b>${esc(x.cat)}</b>${pk.length ? ` (e.g. ${pk.map(k => `${esc(displaySym(k))} ${badgeMini(k.a.signal.action)}`).join(", ")})` : ""}.</li>`;
    }).join("")}</ul>`;
    if (A.months) h += `<p class="small muted">At ${money(plan.monthly)}/month, you'd be back within tolerance in about <b>${A.months} month${A.months > 1 ? "s" : ""}</b> without selling anything (estimate, ignores price moves).</p>`;
  }
  const over = A.off.filter(r => r.diff > 0), under = A.off.filter(r => r.diff < 0);
  if (over.length || under.length) {
    h += `<h3>To rebalance now</h3><ul class="tight">`;
    over.forEach(r => { const pk = picks(r, "sell"); h += `<li>Reduce <b>${esc(r.cat)}</b> by <b>${money(-r.gapUsd)}</b>${pk.length ? `. Trim first: ${pk.map(k => `${esc(displaySym(k))} ${badgeMini(k.a.signal.action)}`).join(", ")}` : r.cat === "Cash" ? ". Move it into the underweight categories" : ""}.</li>`; });
    under.forEach(r => { const pk = picks(r, "buy"); h += `<li>Add <b>${money(r.gapUsd)}</b> to <b>${esc(r.cat)}</b>${pk.length ? `. Best candidates: ${pk.map(k => `${esc(displaySym(k))} ${badgeMini(k.a.signal.action)}`).join(", ")}` : r.holdings.length ? "" : ". You hold nothing here yet"}.</li>`; });
    h += `</ul><p class="small muted">Selling can trigger fees or taxes. Using new money only (above) avoids that but is slower.</p>`;
  }
  if (onTrack && !A.split.length) h += `<p>Keep investing according to your targets.</p>`;
  h += `<p class="note" style="margin:8px 0 0">Candidates are ranked by each holding's signal (BUY first; SELL-rated holdings are never suggested for buying).</p></div>`;

  // editor
  h += `<h2 class="sec">Your plan</h2><div class="card"><form id="plan-form">
    ${PLAN_CATS.map(c => `<div class="plan-in"><span><i style="background:${CAT_COLORS[c]}"></i>${esc(c)}</span>
      <input name="t:${esc(c)}" type="number" step="any" min="0" max="100" inputmode="decimal" value="${esc(plan.targets[c] ?? 0)}"><span class="muted">%</span></div>`).join("")}
    <div class="plan-in total"><span>Total</span><b class="num ${Math.abs(A.sumTargets - 100) > 0.01 ? "down" : "up"}" id="plan-sum">${fmt(A.sumTargets, 1)}%</b><span></span></div>
    <div class="plan-in"><span>Monthly investment (USD)</span><input name="monthly" type="number" step="any" min="0" inputmode="decimal" value="${esc(plan.monthly ?? 0)}"><span></span></div>
    <div class="plan-in"><span>Tolerance (± pts)</span><input name="tolerance" type="number" step="any" min="0" inputmode="decimal" value="${esc(plan.tolerance ?? 5)}"><span></span></div>
    </form>
    <div class="btn-row"><button class="btn" id="plan-save">Save plan</button><button class="btn ghost" id="plan-actual">Use current mix as plan</button></div>
    <p class="note">"Use current mix" sets your targets to today's actual allocation, as a starting point you can tweak.</p></div>`;
  return h;
}
function readPlanForm() {
  const f = $("#plan-form"), targets = {};
  PLAN_CATS.forEach(c => targets[c] = parseFloat(f.elements.namedItem("t:" + c).value) || 0);
  return { targets, monthly: parseFloat(f.elements.namedItem("monthly").value) || 0, tolerance: parseFloat(f.elements.namedItem("tolerance").value) || 0 };
}

function bigMoney(n) {
  // $ 53,712.14 with small currency sign and decimals (getquin style)
  if (n == null || isNaN(n)) return "–";
  const [i, d] = fmt(n, 2).split(".");
  return `<span class="cur">$</span>${i}<span class="dec">.${d}</span>`;
}
function rowName(r) {
  if (r.manual) return r.name;
  if (METALS[r.symbol]) return METALS[r.symbol];
  return (r.a?.name || r.symbol).replace(/\s+(K\.S\.C\.?P?\.?|K\.P\.S\.C\.?|\(Public\)|Inc\.?|Corporation|Corp\.?|Holdings?,? Inc\.?|Company|Co\.|plc|N\.V\.|Limited|Ltd\.?)(?=\s|$).*$/i, "").trim() || r.symbol;
}
function renderPortfolio() {
  setHeader("Portfolio", false);
  if (!state.data) return banners() + `<div class="card muted">Loading…</div>`;
  const p = positions();
  const series = portfolioSeries(p);
  let h = banners();
  let rangeChg = null, rangeAbs = null;
  if (series) {
    const L = series.values.length, n = Math.min(state.pRange, L - 1);
    const g = gainBetween(series, L - 1 - n, L - 1);
    rangeAbs = g.gain; rangeChg = g.pct;
  }
  const rlabel = RANGES.find(r => r[0] === state.pRange)?.[1] || "";
  const arrow = n => n >= 0 ? "↗" : "↘";
  h += `<section class="hero3">
    <div class="h-row">
      <div><div class="h-label">Total balance</div><div class="h-total num">${bigMoney(p.totalUsd)}</div></div>
      <div class="h-chg num ${cls(p.dayUsd)}"><div class="h-label">Today</div><div>${arrow(p.dayUsd)} ${fmt(Math.abs(p.dayPct), 2)}%</div><div>${signed(p.dayUsd, 2, "").replace(/^([+−])/, "$1$")}</div></div>
    </div>
    <div class="chart-wrap pchart" id="pchart"></div>
    <div class="h-range num">${rangeChg != null ? `<span class="muted">${esc(rlabel)}</span> <span class="${cls(rangeAbs)}">${signed(rangeChg)} · ${signed(rangeAbs, 0, "").replace(/^([+−])/, "$1$")}</span>` : ""}</div>
    <div class="ranges pills">${RANGES.map(([n, l]) => `<button data-prange="${n}" class="${state.pRange === n ? "on" : ""}">${l}</button>`).join("")}</div>
  </section>`;

  const sig = { BUY: 0, HOLD: 0, SELL: 0 };
  p.rows.forEach(r => { if (r.a?.signal && sig[r.a.signal.action] != null) sig[r.a.signal.action]++; });
  h += `<div class="tiles">
    <div class="tile"><div class="t-label">Total profit</div><div class="t-val num ${cls(p.plUsd)}">${signed(p.plUsd, 0, "").replace(/^([+−])/, "$1$")}</div><div class="t-sub num ${cls(p.plPct)}">${signed(p.plPct)}</div></div>
    <div class="tile"><div class="t-label">Invested</div><div class="t-val num">${money(p.costUsd).replace(/\.\d+$/, "")}</div><div class="t-sub">cost basis</div></div>
    <div class="tile"><div class="t-label">Signals</div><div class="t-val sigs"><span class="up">${sig.BUY}</span><span class="warn">${sig.HOLD}</span><span class="down">${sig.SELL}</span></div><div class="t-sub">buy · hold · sell</div></div>
  </div>`;

  const movers = p.rows.filter(r => !r.manual && r.a?.dayChangePct != null).sort((a, b) => b.a.dayChangePct - a.a.dayChangePct);
  if (movers.length >= 2) {
    h += `<h2 class="sec">Today's movers</h2><div class="movers">${movers.map(r => `
      <button class="mover" data-open="${esc(r.symbol)}">${avatar(displaySym(r), r.symbol)}<span class="m-sym">${esc(displaySym(r))}</span>
      <span class="m-chg num ${cls(r.a.dayChangePct)}">${signed(r.a.dayChangePct)}</span></button>`).join("")}</div>`;
  }

  // Positions: value on top, % below. Daily = today's move, P&L = return since you bought.
  const daily = state.show !== "pl";
  // Group order Wahab wants; biggest value first inside each group
  const ORDER = ["US stocks", "Kuwait (KSE)", "Commodities", "Other markets", "Real estate", "Fixed deposit", "Cash", "Other"];
  const rank = r => { const i = ORDER.indexOf(category(r)); return i < 0 ? ORDER.length : i; };
  const rows = [...p.rows].sort((a, b) => rank(a) - rank(b) || (b.valueUsd || 0) - (a.valueUsd || 0));
  h += `<div class="sec-row"><h2 class="sec">Positions</h2><div class="seg small-seg">${[["daily", "Daily"], ["pl", "P&L"]].map(([k, l]) => `<button data-show="${k}" class="${(daily ? "daily" : "pl") === k ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <div class="list">`;
  const right = (r) => {
    const pct = daily ? (r.manual ? null : r.a?.dayChangePct) : r.plPct;
    const abs = daily ? r.dayUsd : (r.valueUsd != null && r.costUsd != null ? r.valueUsd - r.costUsd : null);
    return `<div class="r-right num"><div class="r-val">${money(r.valueUsd)}</div>
      <div class="r-pct ${pct == null ? "muted" : cls(pct)}">${pct == null ? "–" : `${pct >= 0 ? "▲" : "▼"} ${fmt(Math.abs(pct), 2)}%`}${!daily && abs != null && pct != null ? `<span class="r-abs"> · ${signed(abs, 0, "").replace(/^([+−])/, "$1$")}</span>` : ""}</div></div>`;
  };
  for (const r of rows) {
    if (r.manual) {
      h += `<div class="row holding manual">${avatar(r.name.slice(0, 2).toUpperCase(), r.name, category(r))}
        <div class="r-main"><div class="r-name">${esc(r.name)}</div><div class="r-sub"><span>${esc(category(r))}</span><span class="qty">${esc(money(r.value, r.currency))}</span></div></div>
        ${right(r)}</div>`;
      continue;
    }
    if (r.missing) {
      h += `<div class="row">${avatar(r.symbol, r.symbol)}<div class="r-main"><div class="r-name">${esc(r.symbol)}</div><div class="r-sub">No prices yet. Tap Update.</div></div></div>`;
      continue;
    }
    h += `<div class="row holding" data-sym="${esc(r.symbol)}">${avatar(displaySym(r), r.symbol)}
      <div class="r-main"><div class="r-name">${esc(rowName(r))}</div><div class="r-sub"><span>${esc(displaySym(r))}</span><span class="qty">${esc(qtyLabel(r))}</span>${badgeMini(r.a.signal.action)}</div></div>
      ${right(r)}</div>`;
  }
  h += `</div>`;
  h += `<p class="note">Values in USD. Prices: ${esc(state.data.source)}, latest as of ${esc(lastClose())}. Auto-refresh after the Kuwait and US closes, or tap Update.</p>`;
  return h;
}
function badgeMini(action) {
  const m = { BUY: ["up", "BUY"], SELL: ["down", "SELL"], HOLD: ["warn", "HOLD"] }[action];
  return m ? `<span class="mini ${m[0]}">${m[1]}</span>` : "";
}
function drawPortfolioChart() {
  const el = $("#pchart"); if (!el) return;
  const s = portfolioSeries(positions()); if (!s) { el.innerHTML = `<p class="muted small">Chart appears once prices load.</p>`; return; }
  const n = Math.min(state.pRange, s.values.length - 1);
  drawArea(el, s.dates.slice(-n - 1), s.values.slice(-n - 1), v => money(v), s.invested.slice(-n - 1));
}

function renderDetail(sym) {
  const a = state.data?.assets?.[sym];
  setHeader(sym, true);
  if (!a || !a.history) return `<div class="card">No price data for ${esc(sym)} yet. Tap Update.</div>`;
  const pos = positions().rows.find(r => r.symbol === sym && !r.missing && !r.manual);
  const i = a.indicators, s = a.signal;
  let h = "";
  if (a.stale) h += `<div class="banner">This data is from an earlier update (latest fetch failed).</div>`;

  h += `<div class="card">
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:6px">${avatar(displaySym({ symbol: sym }), sym)}
      <div style="min-width:0"><div style="font-weight:700">${esc(a.name)}</div><div class="muted small">${esc(sym)}${a.sector ? " · " + esc(a.sector) : ""}</div></div></div>
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <div style="font-size:22px;font-weight:700" class="num">${money(a.price, a.currency)}</div>
      <div class="num ${cls(a.dayChangePct)}">${signed(a.dayChangePct)}</div>
    </div>
    <div class="muted small">${a.live ? "Latest price, fetched " + esc(ago(a.live)) : "Close of " + esc(a.asOf)}</div>
    <div class="ranges" style="margin-top:10px">${[[21, "1M"], [63, "3M"], [126, "6M"], [260, "1Y"]].map(([n, l]) =>
      `<button data-range="${n}" class="${state.range === n ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="chart-wrap" id="chart"></div>
    <div class="legend"><span><i style="background:${a.dayChangePct >= 0 ? "var(--good)" : "var(--bad)"}"></i>Price</span>
      <span><i style="background:var(--series-2)"></i>50-day average</span>
      <span><i style="background:var(--series-3)"></i>200-day average</span></div>
  </div>`;

  if (pos) {
    h += `<div class="card"><h2>Your position</h2><div class="stats num">
      <div><span class="muted">Quantity</span><span>${pos.unit === "g" ? qtyLabel(pos) : fmt(pos.qty, pos.qty % 1 ? 4 : 0)}</span></div>
      <div><span class="muted">${pos.divs?.length ? "Avg price (after dividends)" : pos.unit === "g" ? "Avg price / gram" : "Avg buy price"}</span><span>${money(pos.unit === "g" ? pos.cost / OZ_G : pos.cost, a.currency)}</span></div>
      ${pos.unit === "g" ? `<div><span class="muted">Price / gram now</span><span>${money(a.price / OZ_G, a.currency)}</span></div>` : ""}
      ${pos.divs?.length ? `<div><span class="muted">Original avg price</span><span>${money(pos.origCost, a.currency)}</span></div>
      <div><span class="muted">Cash dividends</span><span>${money(pos.divCash, a.currency)}</span></div>
      <div><span class="muted">Bonus shares</span><span>${fmt(pos.bonus, 0)}</span></div>` : ""}
      <div><span class="muted">Value</span><span>${money(pos.value, a.currency)}</span></div>
      <div><span class="muted">Profit/loss</span><span class="${cls(pos.pl)}">${signed(pos.pl, 2, "")} (${signed(pos.plPct)})</span></div>
      <div><span class="muted">Share of portfolio</span><span>${fmt(pos.weight, 1)}%</span></div>
    </div></div>`;
  }

  h += `<div class="card"><h2>What's going on</h2><p style="margin:0">${esc(a.summary)}</p>
    ${a.about ? `<h3>What it is</h3><p style="margin:0" class="small">${esc(a.about)}</p>` : ""}</div>`;

  h += `<div class="card"><h2>Signal: ${badge(s.action)} <span class="muted small">score ${s.score > 0 ? "+" : ""}${s.score} of ±${s.max}</span></h2>
    <p class="small muted" style="margin:0 0 6px">Each factor adds +1 (bullish), 0 or −1 (bearish). +3 or more = BUY, −3 or less = SELL, otherwise HOLD.</p>
    <table><tr><th>Factor</th><th>Value</th><th style="text-align:right">Pts</th></tr>
    ${s.factors.map(f => `<tr><td>${esc(f.name)}<div class="small muted">${esc(f.why)}</div></td><td class="num">${esc(f.value)}</td>
      <td class="pts num ${f.points > 0 ? "up" : f.points < 0 ? "down" : ""}">${f.points > 0 ? "+" : f.points < 0 ? "−" : ""}${Math.abs(f.points)}</td></tr>`).join("")}
    </table>`;
  if (pos) {
    const adv = positionAdvice(pos);
    if (adv.length) h += `<h3>For your position</h3><ul class="tight small">${adv.map(t => `<li>${esc(t)}</li>`).join("")}</ul>`;
  }
  h += `<p class="note">Based on price trends only (technical analysis). It does not know about earnings, valuation or events. Use it as one input, not a guarantee.</p></div>`;

  h += `<div class="card"><h2>Key numbers</h2><div class="stats num">
    <div><span class="muted">1 week</span><span class="${cls(i.ret1w)}">${signed(i.ret1w)}</span></div>
    <div><span class="muted">1 month</span><span class="${cls(i.ret1m)}">${signed(i.ret1m)}</span></div>
    <div><span class="muted">3 months</span><span class="${cls(i.ret3m)}">${signed(i.ret3m)}</span></div>
    <div><span class="muted">1 year</span><span class="${cls(i.ret1y)}">${signed(i.ret1y)}</span></div>
    <div><span class="muted">52w high</span><span>${pfmt(i.high52w)}</span></div>
    <div><span class="muted">52w low</span><span>${pfmt(i.low52w)}</span></div>
    <div><span class="muted">RSI (14)</span><span>${fmt(i.rsi14, 1)}</span></div>
    <div><span class="muted">Volatility/yr</span><span>${fmt(i.volatility, 1)}%</span></div>
    <div><span class="muted">Worst drop 1y</span><span>${fmt(i.maxDrawdown1y, 1)}%</span></div>
    ${a.peRatio ? `<div><span class="muted">P/E ratio</span><span>${fmt(a.peRatio, 1)}</span></div>` : ""}
  </div></div>`;

  h += `<div class="card"><h2>News</h2>${newsList(a.news) || '<p class="muted small">No recent news found.</p>'}</div>`;
  return h;
}

function newsList(items, withSym) {
  return (items || []).map(n => {
    const u = safeUrl(n.url), th = safeUrl(n.thumb);
    const inner = `<div class="n-body">
        <div class="n-meta">${withSym ? `<span class="tag">${esc(withSym(n))}</span>` : ""}<span>${esc(n.publisher || "")}</span>${n.time ? `<span>· ${esc(ago(n.time))}</span>` : ""}</div>
        <div class="n-title">${esc(n.title)}</div>
        ${n.summary ? `<div class="n-sum">${esc(n.summary)}</div>` : ""}
      </div>${th ? `<img class="n-img" src="${esc(th)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}`;
    return u ? `<a class="news-card" href="${esc(u)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="news-card">${inner}</div>`;
  }).join("");
}

function dayBucket(iso) {
  const t = new Date(iso); if (isNaN(t)) return "Earlier";
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const diff = (d0 - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5;
  return diff <= 0 ? "Today" : diff === 1 ? "Yesterday" : diff < 7 ? "This week" : "Earlier";
}

function renderNews() {
  setHeader("News", false);
  if (!state.data) return banners();
  const rows = positions().rows.filter(r => !r.manual && r.symbol && state.data.assets[r.symbol]);
  const syms = [...new Set(rows.map(r => r.symbol))];
  const all = [];
  syms.forEach(sym => (state.data.assets[sym]?.news || []).forEach(n => all.push({ ...n, sym })));
  // the same story often appears under several tickers: keep one copy, list all its tickers
  const byTitle = new Map();
  all.forEach(n => { const k = n.title; if (byTitle.has(k)) byTitle.get(k).syms.push(n.sym); else byTitle.set(k, { ...n, syms: [n.sym] }); });
  let items = [...byTitle.values()].sort((a, b) => new Date(b.time || 0) - new Date(a.time || 0));
  const counts = {}; items.forEach(n => n.syms.forEach(s => counts[s] = (counts[s] || 0) + 1));
  if (state.newsFilter !== "ALL") items = items.filter(n => n.syms.includes(state.newsFilter));
  const label = s => displaySym({ symbol: s });

  let h = banners() + `<div class="filters">
    <button data-nf="ALL" class="${state.newsFilter === "ALL" ? "on" : ""}">All <span class="cnt">${byTitle.size}</span></button>
    ${syms.map(s => `<button data-nf="${esc(s)}" class="${state.newsFilter === s ? "on" : ""}">${esc(label(s))} <span class="cnt">${counts[s] || 0}</span></button>`).join("")}
  </div>`;
  if (state.newsFilter !== "ALL") {
    const a = state.data.assets[state.newsFilter];
    if (a?.price != null) h += `<div class="news-head row holding" data-sym="${esc(a.symbol)}">${avatar(label(a.symbol), a.symbol)}
      <div class="r-main"><div class="r-sym">${esc(a.name)}</div><div class="r-sub">${esc(a.signal?.action || "")} · score ${a.signal?.score ?? "–"}</div></div>
      <div class="r-right num"><div>${money(a.price, a.currency)}</div><div class="chg ${cls(a.dayChangePct)}">${signed(a.dayChangePct)}</div></div></div>`;
  }
  if (!items.length) return h + `<div class="card muted">No recent news${state.newsFilter !== "ALL" ? " for this holding (Yahoo has little news for some markets, e.g. Kuwait)" : ""}.</div>`;
  const groups = {};
  items.slice(0, 60).forEach(n => (groups[dayBucket(n.time)] ||= []).push(n));
  for (const g of ["Today", "Yesterday", "This week", "Earlier"]) {
    if (!groups[g]) continue;
    h += `<h2 class="sec">${g}</h2><div class="news-list">${newsList(groups[g], n => n.syms.map(label).join(" · "))}</div>`;
  }
  return h + `<p class="note">Headlines from Yahoo Finance for the assets you hold. Tap to read the full article.</p>`;
}

function renderHoldings() {
  setHeader("My holdings", false);
  let h = banners() + `<div class="card"><h2>Stocks</h2>
    <p class="small muted" style="margin-top:0">Type a ticker or company name and pick it from the list; the app finds the price. Price is in the stock's currency (Kuwait in KWD). Bought more later? Add another row with the same stock and its date.</p>`;
  state.holdings.forEach((x, idx) => {
    if (x.manual || x.div || x.unit === "g") return;
    const a = state.data?.assets?.[x.symbol];
    h += `<form class="hold-row" data-idx="${idx}">
      <div class="span2 ac-wrap"><label>Symbol${a?.name ? ` · <span class="muted">${esc(a.name)}</span>` : ""}</label><input name="symbol" class="sym-in" value="${esc(x.symbol)}" placeholder="Ticker or name" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"><div class="ac"></div></div>
      <div class="span2"><label>Purchase date</label><input name="date" type="date" max="${today()}" value="${esc(x.date || "")}"></div>
      <div><label>Quantity</label><input name="qty" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.qty)}"></div>
      <div><label>Avg buy price</label><input name="cost" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.cost)}"></div>
      <button type="button" class="btn danger" data-del="${idx}" aria-label="Remove">✕</button>
    </form>`;
  });
  h += `<button class="btn ghost" id="add">+ Add stock</button>
    <p class="note">Prices and signals work for any stock you add. News and company info appear for stocks in the tracker's list; ask Claude to add new ones.</p></div>
    <div class="card"><h2>Gold & silver</h2>
    <p class="small muted" style="margin-top:0">Physical metal in grams. Value follows the world gold/silver price (COMEX futures, USD), converted from ounces to grams.</p>`;
  state.holdings.forEach((x, idx) => {
    if (x.unit !== "g") return;
    const a = state.data?.assets?.[x.symbol];
    h += `<form class="hold-row metal-row" data-idx="${idx}">
      <div><label>Metal</label><select name="symbol">${Object.entries(METALS).map(([k, l]) => `<option value="${k}" ${k === x.symbol ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div><label>Purchase date</label><input name="date" type="date" max="${today()}" value="${esc(x.date || "")}"></div>
      <div><label>Grams</label><input name="qty" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.qty)}"></div>
      <div><label>Avg price / gram (USD)</label><input name="cost" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.cost)}"></div>
      <button type="button" class="btn danger" data-del="${idx}" aria-label="Remove">✕</button>
      ${a?.price ? `<div class="span-all small muted">Today: $${fmt(a.price / OZ_G, 2)} per gram</div>` : ""}
    </form>`;
  });
  h += `<button class="btn ghost" id="add-metal">+ Add gold or silver</button></div>
    <div class="card"><h2>Manual assets</h2>
    <p class="small muted" style="margin-top:0">For things without a market price, like Stake real estate. Update the current value yourself.</p>`;
  state.holdings.forEach((x, idx) => {
    if (!x.manual) return;
    h += `<form class="hold-row manual-row" data-idx="${idx}">
      <div class="span2"><label>Name</label><input name="name" value="${esc(x.name)}"></div>
      <div class="span2"><label>Date invested</label><input name="date" type="date" max="${today()}" value="${esc(x.date || "")}"></div>
      <div><label>Invested</label><input name="invested" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.invested)}"></div>
      <div><label>Current value</label><input name="value" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.value)}"></div>
      <div><label>Currency</label><select name="currency">${MANUAL_CCYS.map(c => `<option ${c === x.currency ? "selected" : ""}>${c}</option>`).join("")}</select></div>
      <button type="button" class="btn danger" data-del="${idx}" aria-label="Remove">✕</button>
      <div class="span-all"><label>Category</label><select name="category">${MANUAL_CATS.map(c => `<option ${c === (x.category || "Real estate") ? "selected" : ""}>${c}</option>`).join("")}</select></div>
    </form>`;
  });
  h += `<button class="btn ghost" id="add-manual">+ Add manual asset</button></div>
    <div class="card"><h2>Dividends</h2>
    <p class="small muted" style="margin-top:0">For Kuwait stocks (works for any stock). Enter bonus shares received, the cash dividend, and the shares you bought with that cash. Your average price adjusts automatically: bonus shares are free and the cash lowers your cost.</p>`;
  state.holdings.forEach((x, idx) => {
    if (!x.div) return;
    h += `<form class="hold-row div-row" data-idx="${idx}">
      <div><label>Symbol</label><input name="symbol" value="${esc(x.symbol)}" autocapitalize="characters" autocorrect="off" spellcheck="false"></div>
      <div><label>Date</label><input name="date" type="date" max="${today()}" value="${esc(x.date || "")}"></div>
      <div><label>Bonus shares</label><input name="bonus" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.bonus || 0)}"></div>
      <div><label>Cash dividend</label><input name="cash" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.cash || 0)}"></div>
      <div><label>Shares bought with it</label><input name="reinvestQty" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.reinvestQty || 0)}"></div>
      <div><label>Price paid</label><input name="reinvestPrice" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.reinvestPrice || 0)}"></div>
      <button type="button" class="btn danger" data-del="${idx}" aria-label="Remove">✕</button>
    </form>`;
  });
  h += `<button class="btn ghost" id="add-div">+ Add dividend</button>
    <p class="note">Example: 5% bonus on 1,000 shares = 50 bonus shares. Cash is in the stock's currency (KWD for Kuwait).</p></div>
    <div class="btn-row"><button class="btn" id="save">Save</button>
    ${state.isExample ? `<button class="btn ghost" id="clear">Clear test portfolio</button>` : ""}</div>`;
  return h;
}

/* Ticker search: matches from your tracker list right away, then Yahoo's search through the relay. */
let acTimer = null, acSeq = 0;
function symbolSearch(input) {
  const box = input.parentElement.querySelector(".ac"), idx = input.form.dataset.idx, q = input.value.trim();
  clearTimeout(acTimer);
  if (q.length < 1) { box.innerHTML = ""; return; }
  const ql = q.toLowerCase();
  const local = Object.values(state.data?.assets || {}).filter(a => a.symbol.toLowerCase().startsWith(ql) || (a.name || "").toLowerCase().includes(ql))
    .slice(0, 5).map(a => ({ symbol: a.symbol, name: a.name, exch: "" }));
  const show = list => {
    const seen = new Set();
    box.innerHTML = list.filter(x => !seen.has(x.symbol) && seen.add(x.symbol)).slice(0, 8).map(x => `<button type="button" class="ac-item" data-pick="${esc(x.symbol)}" data-idx="${esc(idx)}">
      ${avatar(displaySym({ symbol: x.symbol }), x.symbol)}<span class="ac-txt"><b>${esc(x.symbol)}</b><small>${esc(x.name || "")}</small></span><span class="ac-ex">${esc(x.exch || "")}</span></button>`).join("");
  };
  show(local);
  const relay = getCfg().relay; if (!relay || q.length < 2) return;
  const seq = ++acSeq;
  acTimer = setTimeout(async () => {
    try {
      const r = await fetch(`${relay}/search?q=${encodeURIComponent(q)}`);
      if (!r.ok || seq !== acSeq) return;
      const d = await r.json();
      if (seq === acSeq && document.contains(box)) show([...local, ...(d.quotes || [])]);
    } catch (_) {}
  }, 250);
}
async function pickSymbol(idx, sym) {
  readForms();
  const h = state.holdings[idx]; if (!h) return;
  h.symbol = sym;
  render();
  const relay = getCfg().relay;
  if (!relay || state.data?.assets?.[sym]?.history) { fillPrice(idx); return; }
  setStatus(`Getting ${sym} price…`);
  try {
    const res = await fetch(`${relay}/prices?symbols=${encodeURIComponent(sym)}`, { cache: "no-store" });
    const body = await res.json();
    if (!body.prices?.[sym]) throw new Error(Object.values(body.errors || {})[0] || "no price");
    readForms(); applyRelay(body); fillPrice(idx); setStatus("");
  } catch (e) { setStatus(`Couldn't get a price for ${sym} (${e.message}).`, "err"); }
}
function fillPrice(idx) {
  const h = state.holdings[idx], a = state.data?.assets?.[h?.symbol];
  if (h && a?.price && !h.cost) h.cost = Math.round(a.price * 10000) / 10000; // start from today's price; change it to what you paid
  render();
}

function renderSettings() {
  setHeader("Settings", false);
  const c = getCfg();
  return `<div class="card"><h2>Private sync</h2>
    <p class="small muted" style="margin-top:0">${getSyncKey() ? `On. Holdings are stored privately on your Cloudflare and shared between your devices. Claude can add holdings for you.${state.syncedAt ? " Last change: " + esc(ago(state.syncedAt)) + "." : ""}` : "Off on this device. Paste your sync code below to load your holdings."}</p>
    ${getSyncKey() ? `<div class="btn-row"><button class="btn ghost" id="sync-now">Sync now</button><button class="btn ghost" id="sync-copy">Copy sync code</button><button class="btn ghost" id="sync-off">Turn off on this device</button></div>
      <p class="small muted">Sync code: use it to connect another device or the Home Screen app. Treat it like a password.</p>`
    : `<label>Sync code</label><input id="sync-code" type="password" placeholder="Paste your sync code" autocapitalize="off" autocorrect="off" spellcheck="false">
      <div class="btn-row"><button class="btn" id="sync-connect">Connect</button></div>
      <p class="small muted">Get the code in Safari: open the app there, Settings, Private sync, Copy sync code.</p>`}
  </div>
  <div class="card"><h2>Update button</h2>
    <p class="small muted" style="margin-top:0">Update uses the price relay first. The GitHub key is a slower backup (about 1 minute) if the relay fails. Saved only on this phone.</p>
    <label>Price relay address</label><input id="cfg-relay" value="${esc(c.relay)}" placeholder="https://porto-relay.….workers.dev" autocapitalize="off" autocorrect="off">
    <p class="small muted">Fast updates (a few seconds). Already set up for you; only change it if Claude tells you to.</p>
    <label>GitHub repo (username/name)</label><input id="cfg-repo" value="${esc(c.repo)}" placeholder="username/portfolio" autocapitalize="off" autocorrect="off">
    <label style="margin-top:8px">GitHub key (token)</label><input id="cfg-token" type="password" value="${esc(c.token)}" placeholder="github_pat_…" autocapitalize="off" autocorrect="off">
    <div class="btn-row"><button class="btn" id="cfg-save">Save</button>${c.token ? `<button class="btn ghost" id="cfg-clear">Remove key</button>` : ""}</div>
  </div>
  <div class="card"><h2>Import holdings</h2>
    <p class="small muted" style="margin-top:0">Usually not needed: Claude adds holdings for you directly. Use this only to load a code or backup yourself.</p>
    <textarea id="imp-text" rows="4" placeholder='{"version":1,"holdings":[...]}' autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
    <div class="btn-row"><label class="btn ghost file-btn">Choose file<input type="file" id="imp-file" accept=".json,application/json,text/plain" hidden></label>
      <button class="btn" id="imp-check">Import</button></div>
    <div id="imp-preview"></div>
  </div>
  <div class="card"><h2>Backup</h2>
    <p class="small muted" style="margin-top:0">Copy everything (holdings, dividends, plan) as text, to keep a backup or move to another phone.</p>
    <div class="btn-row"><button class="btn ghost" id="exp-copy">Copy backup</button></div>
  </div>` + renderAbout();
}

/* ---------- import / export ---------- */
function parseImport(text) {
  let d; try { d = JSON.parse(text); } catch (_) { throw new Error("That isn't a valid import code. Paste the whole text."); }
  const list = Array.isArray(d) ? d : d.holdings;
  if (!Array.isArray(list)) throw new Error("No holdings found in the code.");
  const num = x => { const n = Number(x); return isFinite(n) && n >= 0 ? n : 0; };
  const str = (x, n = 80) => String(x ?? "").slice(0, n);
  const date = x => /^\d{4}-\d{2}-\d{2}$/.test(x || "") ? x : "";
  const holdings = list.map(h => {
    if (h.div) return { div: true, symbol: str(h.symbol, 20).toUpperCase(), date: date(h.date), bonus: num(h.bonus), cash: num(h.cash), reinvestQty: num(h.reinvestQty), reinvestPrice: num(h.reinvestPrice) };
    if (h.manual) return { manual: true, name: str(h.name), invested: num(h.invested), value: num(h.value), currency: MANUAL_CCYS.includes(h.currency) ? h.currency : "USD",
      date: date(h.date), category: MANUAL_CATS.includes(h.category) ? h.category : "Other" };
    return { symbol: str(h.symbol, 20).toUpperCase(), qty: num(h.qty), cost: num(h.cost), date: date(h.date) };
  }).filter(h => h.div ? h.symbol : h.manual ? h.name : h.symbol && h.qty > 0);
  let plan = null;
  if (d.plan?.targets) { plan = { targets: {}, monthly: num(d.plan.monthly), tolerance: num(d.plan.tolerance ?? 5) }; PLAN_CATS.forEach(c => plan.targets[c] = num(d.plan.targets[c])); }
  return { holdings, plan };
}
function importPreview(text) {
  const box = $("#imp-preview");
  try {
    const r = parseImport(text);
    state.pendingImport = r;
    const n = k => r.holdings.filter(k).length;
    box.innerHTML = `<div class="banner" style="margin-top:10px">Found <b>${n(h => !h.manual && !h.div)}</b> stocks/commodities, <b>${n(h => h.manual)}</b> manual assets, <b>${n(h => h.div)}</b> dividends${r.plan ? " and a plan" : ""}.
      <ul class="tight small">${r.holdings.slice(0, 40).map(h => `<li>${h.div ? `Dividend ${esc(h.symbol)} ${esc(h.date)}` : h.manual ? `${esc(h.name)} · ${money(h.value, h.currency)}` : `${esc(h.symbol)} · ${fmt(h.qty, h.qty % 1 ? 4 : 0)} @ ${esc(h.cost)}${h.date ? " · " + esc(h.date) : ""}`}</li>`).join("")}</ul>
      ${state.isExample ? "This replaces the test portfolio." : "These are added to your holdings. A stock already there gets the new position; everything else stays."}
      <div class="btn-row"><button class="btn" id="imp-go">${state.isExample ? "Yes, replace" : "Add to my holdings"}</button><button class="btn ghost" id="imp-cancel">Cancel</button></div></div>`;
  } catch (e) { state.pendingImport = null; box.innerHTML = `<div class="banner err" style="margin-top:10px">${esc(e.message)}</div>`; }
}

function renderAbout() {
  return `<div class="card"><h2>Where the numbers come from</h2><ul class="tight small">
    <li>Prices, history and news: ${esc(state.data?.source || "Yahoo Finance")}. Daily closing prices, refreshed once a day after the US market close (1:30 AM Riyadh), or when you tap Update.</li>
    <li>Your quantities and buy prices stay on this phone only.</li>
    <li>Totals are converted to USD with the latest exchange rate.</li></ul></div>
  <div class="card"><h2>How the signal works</h2><ul class="tight small">
    <li><b>Moving averages</b>: the average price over the last 50 or 200 trading days. Price above them means the trend is up.</li>
    <li><b>RSI</b>: 0 to 100 momentum gauge. Above 70 = ran up fast (overbought), below 30 = sold off hard (oversold).</li>
    <li><b>MACD</b>: compares a fast and a slow average to spot momentum turning.</li>
    <li><b>3-month return</b>: is it rising or falling recently?</li>
    <li>Each factor scores +1, 0 or −1. Total ≥ +3 = BUY, ≤ −3 = SELL, otherwise HOLD.</li></ul>
    <p class="note">These rules follow price trends only. They can be wrong, especially around earnings or big news.</p></div>`;
}

// ---------- chart ----------
function drawChart() {
  const el = $("#chart"); if (!el) return;
  const a = state.data.assets[state.detail], H = a.history, n = Math.min(state.range, H.close.length);
  const start = H.close.length - n;
  const src = { close: H.close, sma50: a.chart.sma50, sma200: a.chart.sma200 };
  const series = [["close", "var(--series-1)"], ["sma50", "var(--series-2)"], ["sma200", "var(--series-3)"]]
    .map(([k, c]) => ({ k, c, v: src[k].slice(start) }));
  const dates = H.dates.slice(start);
  const vals = series.flatMap(s => s.v).filter(v => v != null);
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
  const W = 340, Ht = 190, L = 4, R = 46, T = 8, B = 20;
  const x = idx => L + (W - L - R) * (n === 1 ? 0 : idx / (n - 1));
  const y = v => T + (Ht - T - B) * (1 - (v - lo) / (hi - lo));
  const path = v => { let d = "", pen = false; v.forEach((p, idx) => { if (p == null) { pen = false; return; } d += (pen ? "L" : "M") + x(idx).toFixed(1) + "," + y(p).toFixed(1); pen = true; }); return d; };
  const ticks = [0, 1, 2, 3].map(t => lo + pad + (hi - lo - 2 * pad) * t / 3);
  let svg = `<svg viewBox="0 0 ${W} ${Ht}" role="img" aria-label="${esc(a.name)} price chart">`;
  ticks.forEach(t => { svg += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="var(--grid)" stroke-width="1"/>
    <text x="${W - R + 4}" y="${y(t) + 4}" font-size="10" fill="var(--text-2)">${fmt(t, t >= 1000 ? 0 : t < 10 ? 3 : 2)}</text>`; });
  [0, n - 1].forEach((idx, j) => svg += `<text x="${x(idx)}" y="${Ht - 5}" font-size="10" fill="var(--text-2)" text-anchor="${j ? "end" : "start"}">${esc(dates[idx])}</text>`);
  const pv = series[0].v, firstI = pv.findIndex(v => v != null);
  const upC = pv[pv.length - 1] >= pv[firstI] ? "var(--good)" : "var(--bad)";
  series[0].c = upC;
  svg += `<defs><linearGradient id="dg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${upC}" stop-opacity=".3"/><stop offset="1" stop-color="${upC}" stop-opacity="0"/></linearGradient></defs>
    <path d="${path(pv)}L${x(n - 1)},${Ht - B}L${x(firstI)},${Ht - B}Z" fill="url(#dg)"/>`;
  series.slice().reverse().forEach(s => svg += `<path d="${path(s.v)}" fill="none" stroke="${s.c}" stroke-width="${s.k === "close" ? 2 : 1.5}" stroke-linejoin="round" stroke-linecap="round" ${s.k === "close" ? "" : 'stroke-dasharray="4 3" opacity=".9"'}/>`);
  svg += `<line id="xh" y1="${T}" y2="${Ht - B}" stroke="var(--text-2)" stroke-width="1" visibility="hidden"/>
    <circle id="xd" r="4" fill="${upC}" stroke="var(--surface)" stroke-width="2" visibility="hidden"/>
    <rect id="hit" x="0" y="0" width="${W}" height="${Ht}" fill="transparent"/></svg><div class="tip" id="tip"></div>`;
  el.innerHTML = svg;
  const lg = document.querySelector(".legend i"); if (lg) lg.style.background = upC;

  const svgEl = el.querySelector("svg"), tip = $("#tip"), xh = $("#xh"), xd = $("#xd");
  const move = ev => {
    const pt = ev.touches ? ev.touches[0] : ev, r = svgEl.getBoundingClientRect();
    const sx = (pt.clientX - r.left) / r.width * W;
    const idx = Math.max(0, Math.min(n - 1, Math.round((sx - L) / (W - L - R) * (n - 1))));
    const c = series[0].v[idx]; if (c == null) return;
    xh.setAttribute("x1", x(idx)); xh.setAttribute("x2", x(idx)); xh.setAttribute("visibility", "visible");
    xd.setAttribute("cx", x(idx)); xd.setAttribute("cy", y(c)); xd.setAttribute("visibility", "visible");
    tip.innerHTML = `<b>${esc(dates[idx])}</b><br>Price ${pfmt(c)}<br>50-day ${pfmt(series[1].v[idx])}<br>200-day ${pfmt(series[2].v[idx])}`;
    tip.style.display = "block";
    const px = x(idx) / W * r.width;
    tip.style.left = Math.max(0, Math.min(r.width - tip.offsetWidth, px - tip.offsetWidth / 2)) + "px";
    tip.style.top = "-4px";
  };
  const hide = () => { tip.style.display = "none"; xh.setAttribute("visibility", "hidden"); xd.setAttribute("visibility", "hidden"); };
  svgEl.addEventListener("pointermove", move);
  svgEl.addEventListener("pointerdown", move);
  svgEl.addEventListener("pointerleave", hide);
  svgEl.addEventListener("touchmove", move, { passive: true });
  svgEl.addEventListener("touchend", hide);
}

// ---------- controller ----------
function render() {
  const view = $("#view");
  if (state.detail) view.innerHTML = renderDetail(state.detail);
  else view.innerHTML = ({ portfolio: renderPortfolio, news: renderNews, holdings: renderHoldings, settings: renderSettings, plan: renderPlan })[state.tab]();
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === state.tab && !state.detail));
  if (state.detail && state.data?.assets?.[state.detail]?.history) drawChart();
  if (!state.detail && state.tab === "portfolio") drawPortfolioChart();
}

function readForms() {
  document.querySelectorAll("form.hold-row").forEach(f => {
    const i = +f.dataset.idx;
    const el = n => f.elements.namedItem(n).value;
    const nf = k => parseFloat(el(k)) || 0;
    state.holdings[i] = f.classList.contains("metal-row")
      ? { symbol: el("symbol"), unit: "g", qty: nf("qty"), cost: nf("cost"), date: el("date") }
      : f.classList.contains("div-row")
      ? { div: true, symbol: el("symbol").trim().toUpperCase(), date: el("date"), bonus: nf("bonus"), cash: nf("cash"), reinvestQty: nf("reinvestQty"), reinvestPrice: nf("reinvestPrice") }
      : f.classList.contains("manual-row")
      ? { manual: true, name: el("name").trim(), invested: parseFloat(el("invested")) || 0, value: parseFloat(el("value")) || 0, currency: el("currency"), date: el("date"), category: el("category") }
      : { symbol: el("symbol").trim().toUpperCase(), qty: parseFloat(el("qty")) || 0, cost: parseFloat(el("cost")) || 0, date: el("date") };
  });
}

document.addEventListener("click", e => {
  if (!e.target.closest(".ac-wrap")) document.querySelectorAll(".ac").forEach(d => d.innerHTML = "");
  const t = e.target.closest("button, .holding, .al-row.cat");
  if (t?.dataset.pick) { pickSymbol(+t.dataset.idx, t.dataset.pick); return; }
  if (t?.dataset.prange) { state.pRange = +t.dataset.prange; render(); return; }
  if (t?.id === "sync-now") { syncPull().then(ok => { setStatus(state.syncError || (ok ? "Synced." : "Up to date."), state.syncError ? "err" : "ok"); render(); setTimeout(() => setStatus(""), 3000); }); return; }
  if (t?.id === "sync-connect") { connectSync($("#sync-code").value); return; }
  if (t?.id === "sync-copy") {
    navigator.clipboard?.writeText(getSyncKey()).then(() => setStatus("Sync code copied. Paste it in the Home Screen app: Settings, Private sync.", "ok"), () => setStatus("Couldn't copy automatically.", "err"));
    setTimeout(() => setStatus(""), 6000); return;
  }
  if (t?.id === "go-settings") { state.tab = "settings"; state.detail = null; render(); window.scrollTo(0, 0); return; }
  if (t?.id === "sync-off") { localStorage.removeItem(SYNC_KEY); state.syncedAt = null; render(); return; }
  if (t?.id === "imp-check") { importPreview($("#imp-text").value.trim()); return; }
  if (t?.id === "imp-cancel") { state.pendingImport = null; $("#imp-preview").innerHTML = ""; return; }
  if (t?.id === "imp-go" && state.pendingImport) {
    state.holdings = state.isExample ? state.pendingImport.holdings : mergeHoldings(state.holdings, state.pendingImport.holdings);
    if (state.pendingImport.plan) localStorage.setItem(PLAN_KEY, JSON.stringify(state.pendingImport.plan));
    saveHoldings();
    state.pendingImport = null; state.tab = "portfolio"; render(); window.scrollTo(0, 0);
    setStatus("Holdings imported. Getting latest prices…", "ok"); updatePrices(); return;
  }
  if (t?.id === "exp-copy") {
    const txt = JSON.stringify({ version: 1, holdings: state.holdings, plan: getPlan().example ? undefined : getPlan() });
    navigator.clipboard?.writeText(txt).then(() => setStatus("Backup copied. Paste it somewhere safe.", "ok"), () => { $("#imp-text").value = txt; setStatus("Couldn't copy automatically; the backup is in the Import box above. Select and copy it.", ""); });
    setTimeout(() => setStatus(""), 5000); return;
  }
  if (t?.dataset.cat) { state.allocOpen = state.allocOpen === t.dataset.cat ? null : t.dataset.cat; render(); return; }
  if (t?.id === "plan-save") { localStorage.setItem(PLAN_KEY, JSON.stringify(readPlanForm())); syncPush(); setStatus("Plan saved.", "ok"); setTimeout(() => setStatus(""), 3000); render(); return; }
  if (t?.id === "plan-actual") {
    const by = catTotals(positions().rows), tot = Object.values(by).reduce((s, c) => s + c.usd, 0), cur = readPlanForm();
    PLAN_CATS.forEach(c => cur.targets[c] = tot ? Math.round((by[c]?.usd || 0) / tot * 1000) / 10 : 0);
    const diff = Math.round((100 - PLAN_CATS.reduce((s, c) => s + cur.targets[c], 0)) * 10) / 10; // fix rounding so it sums to 100
    const big = PLAN_CATS.reduce((m, c) => cur.targets[c] > cur.targets[m] ? c : m, PLAN_CATS[0]); cur.targets[big] = Math.round((cur.targets[big] + diff) * 10) / 10;
    localStorage.setItem(PLAN_KEY, JSON.stringify(cur)); syncPush(); render(); return;
  }
  if (t?.dataset.alloc) { state.alloc = t.dataset.alloc; render(); return; }
  if (t?.dataset.show) { state.show = t.dataset.show; render(); return; }
  if (t?.dataset.nf) { state.newsFilter = t.dataset.nf; render(); return; }
  if (t?.dataset.open) { state.detail = t.dataset.open; render(); window.scrollTo(0, 0); return; }
  if (!t) return;
  if (t.matches(".tabs button")) { state.tab = t.dataset.tab; state.detail = null; render(); window.scrollTo(0, 0); }
  else if (t.id === "back") { state.detail = null; render(); }
  else if (t.matches(".holding.manual")) { state.tab = "holdings"; render(); window.scrollTo(0, 0); }
  else if (t.matches(".holding")) { state.detail = t.dataset.sym; render(); window.scrollTo(0, 0); }
  else if (t.dataset.range) { state.range = +t.dataset.range; render(); }
  else if (t.id === "add") { readForms(); state.holdings.push({ symbol: "", qty: 0, cost: 0, date: today() }); render(); }
  else if (t.id === "add-metal") { readForms(); const g = state.data?.assets?.["GC=F"]?.price; state.holdings.push({ symbol: "GC=F", unit: "g", qty: 0, cost: g ? Math.round(g / OZ_G * 100) / 100 : 0, date: today() }); render(); }
  else if (t.id === "add-div") { readForms(); const kw = state.holdings.find(h => /\.KW$/.test(h.symbol || "")); state.holdings.push({ div: true, symbol: kw?.symbol || "", date: today(), bonus: 0, cash: 0, reinvestQty: 0, reinvestPrice: 0 }); render(); }
  else if (t.id === "add-manual") { readForms(); state.holdings.push({ manual: true, name: "", invested: 0, value: 0, currency: "USD", date: today(), category: "Real estate" }); render(); }
  else if (t.dataset.del != null) { readForms(); state.holdings.splice(+t.dataset.del, 1); render(); }
  else if (t.id === "save") { readForms(); state.holdings = state.holdings.filter(h => h.div ? h.symbol && (h.bonus || h.cash || h.reinvestQty) : h.manual ? h.name && (h.value > 0 || h.invested > 0) : h.symbol && h.qty > 0); saveHoldings(); state.tab = "portfolio"; render();
    if (state.holdings.some(h => h.symbol && !state.data?.assets?.[h.symbol]?.history)) updatePrices(); }
  else if (t.id === "clear") { state.holdings = []; saveHoldings(); render(); }
  else if (t.id === "refresh") updatePrices();
  else if (t.id === "cfg-save") {
    localStorage.setItem(CFG_KEY, JSON.stringify({ relay: $("#cfg-relay").value.trim(), repo: $("#cfg-repo").value.trim(), token: $("#cfg-token").value.trim() }));
    setStatus("Settings saved.", "ok"); setTimeout(() => setStatus(""), 3000); render();
  }
  else if (t.id === "cfg-clear") { const c = getCfg(); localStorage.setItem(CFG_KEY, JSON.stringify({ relay: c.relay, repo: c.repo, token: "" })); render(); }
});

document.addEventListener("input", e => {
  if (e.target.classList.contains("sym-in")) { symbolSearch(e.target); return; }
  if (e.target.form?.id !== "plan-form") return;
  const sum = PLAN_CATS.reduce((s, c) => s + (parseFloat(e.target.form.elements.namedItem("t:" + c).value) || 0), 0);
  const el = $("#plan-sum"); el.textContent = fmt(sum, 1) + "%"; el.className = "num " + (Math.abs(sum - 100) > 0.01 ? "down" : "up");
});
document.addEventListener("change", e => {
  if (e.target.id !== "imp-file" || !e.target.files[0]) return;
  e.target.files[0].text().then(txt => { $("#imp-text").value = txt; importPreview(txt.trim()); });
});
/* Dark-mode logos: if the logo has a see-through background, draw it in white on the dark circle (like getquin).
   If it has its own solid background, show it as is, filling the circle. Result is remembered per logo. */
const logoKind = {};
function styleLogo(img) {
  const src = img.currentSrc || img.src;
  let kind = logoKind[src];
  if (!kind) {
    try {
      const N = 24, c = document.createElement("canvas"); c.width = c.height = N;
      const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, N, N);
      const d = g.getImageData(0, 0, N, N).data;
      let clear = 0, edge = 0;
      for (let i = 0; i < N; i++) for (const [x, y] of [[i, 0], [i, N - 1], [0, i], [N - 1, i]]) { edge++; if (d[(y * N + x) * 4 + 3] < 40) clear++; }
      if (clear / edge <= 0.5) kind = "solid";
      else {
        // Keep the logo's own colors on the dark circle. Only an all-black/grey logo would be invisible there,
        // so that one is lightened to white.
        let n = 0, lum = 0, sat = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) {
          const r = d[i], g2 = d[i + 1], b = d[i + 2], mx = Math.max(r, g2, b), mn = Math.min(r, g2, b);
          n++; lum += 0.299 * r + 0.587 * g2 + 0.114 * b; sat += mx - mn;
        }
        kind = n && lum / n < 70 && sat / n < 40 ? "mono" : "color";
      }
    } catch (_) { kind = "solid"; }
    logoKind[src] = kind;
  }
  img.classList.add(kind);
  img.parentElement?.classList.add("has-logo"); // hide the fallback letters behind it
}
document.addEventListener("load", e => { if (e.target.classList?.contains("logo")) styleLogo(e.target); }, true);
// Hide news pictures that fail to load
document.addEventListener("error", e => { if (e.target.classList?.contains("n-img") || e.target.classList?.contains("logo")) e.target.remove(); }, true);

(async function init() {
  const m = location.hash.match(/key=([A-Za-z0-9_-]{20,})/);
  if (m) { localStorage.setItem(SYNC_KEY, m[1]); history.replaceState(null, "", location.pathname); }
  loadHoldings();
  // Ask the browser not to clear this app's saved data (holdings, sync key)
  try { navigator.storage?.persist?.(); } catch (_) {}
  render();
  const pulled = syncPull();
  await loadData();
  if (await pulled) setStatus("Synced your holdings.", "ok"), setTimeout(() => setStatus(""), 3000);
  render();
  if (m && getSyncKey()) updatePrices();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  // Refresh data when the app comes back to the foreground
  document.addEventListener("visibilitychange", async () => { if (!document.hidden) { await Promise.all([loadData(), syncPull()]); render(); } });
})();
