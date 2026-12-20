"use strict";
/* Portfolio tracker. Market data comes from data/data.json (refreshed by GitHub Actions).
   Your holdings (quantities, buy prices) are stored only on this phone, in localStorage. */

const STORE_KEY = "holdings.v1";
const CFG_KEY = "github.v1";
const WORKFLOW = "update-data.yml";
// Simple test portfolio (not real holdings)
const EXAMPLE_HOLDINGS = [
  { symbol: "AAPL", qty: 10, cost: 250 },
  { symbol: "MSFT", qty: 5, cost: 420 },
  { symbol: "GC=F", qty: 1, cost: 3500 },
  { symbol: "CL=F", qty: 10, cost: 75 },
];

const state = { data: null, holdings: [], isExample: false, tab: "portfolio", detail: null, range: 260, error: null, busy: false };

// ---------- helpers ----------
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 2) => n == null || isNaN(n) ? "–" : Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (n, ccy = "USD") => n == null || isNaN(n) ? "–" : (ccy === "USD" ? "$" : ccy + " ") + fmt(n);
const signed = (n, d = 2, suffix = "%") => n == null || isNaN(n) ? "–" : (n >= 0 ? "+" : "−") + fmt(Math.abs(n), d) + suffix;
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
  state.holdings = EXAMPLE_HOLDINGS.map(h => ({ ...h }));
  state.isExample = true;
}
function saveHoldings() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state.holdings));
  state.isExample = false;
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
  return { repo: c.repo || guessRepo(), token: c.token || "" };
}
function setStatus(text, kind) {
  const el = $("#status");
  el.hidden = !text; el.textContent = text || ""; el.className = "status" + (kind ? " " + kind : "");
}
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
          state.data = d; state.error = null; render();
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

async function loadData() {
  try {
    const res = await fetch("data/data.json?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    state.data = await res.json();
    state.error = null;
  } catch (e) {
    state.error = "Could not load market data (" + e.message + ").";
  }
}

// ---------- portfolio math ----------
function positions() {
  const assets = state.data?.assets || {};
  const fx = state.data?.fx || { USD: 1 };
  const rows = state.holdings.map(h => {
    const a = assets[h.symbol];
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
      : `The trend score is ${s.score} of ±${s.max} (bearish) and you are down ${fmt(Math.abs(r.plPct), 1)}%. Decide on an exit level now (for example below the 52-week low of ${fmt(r.a.indicators.low52w)}) rather than hoping.`);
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
  const u = state.data?.updatedAt;
  $("#updated").textContent = u ? "Data " + ago(u) : "";
}

function banners() {
  let h = "";
  if (state.error) h += `<div class="banner err">${esc(state.error)}</div>`;
  if (state.isExample) h += `<div class="banner"><b>TEST PORTFOLIO.</b> Made-up quantities and buy prices for testing. Prices are real. Enter your own under <b>My holdings</b> when ready.</div>`;
  const errs = Object.keys(state.data?.errors || {});
  if (errs.length) h += `<div class="banner">Latest update failed for: ${esc(errs.join(", "))}. Showing older data for those.</div>`;
  return h;
}

function badge(action) {
  const icon = { BUY: "▲", SELL: "▼", HOLD: "■" }[action];
  return `<span class="badge ${icon ? action : "NA"}">${icon || ""} ${esc(action)}</span>`;
}

function renderPortfolio() {
  setHeader("Portfolio", false);
  if (!state.data) return banners() + `<div class="card muted">Loading…</div>`;
  const p = positions();
  let h = banners();
  h += `<div class="card hero">
    <div class="muted small">Total value (USD)</div>
    <div class="big num">${money(p.totalUsd)}</div>
    <div class="row num">
      <span>Today: <b class="${cls(p.dayUsd)}">${signed(p.dayUsd, 2, "")} (${signed(p.dayPct)})</b></span>
      <span>Total P/L: <b class="${cls(p.plUsd)}">${signed(p.plUsd, 2, "")} (${signed(p.plPct)})</b></span>
    </div></div>`;

  for (const r of p.rows) {
    if (r.missing) {
      h += `<div class="card"><b>${esc(r.symbol)}</b> <span class="muted small">No data yet. Ask Claude to add this symbol to the tracker.</span></div>`;
      continue;
    }
    h += `<div class="card holding" data-sym="${esc(r.symbol)}">
      <div><div class="sym">${esc(r.symbol)}</div><div class="name">${esc(r.a.name)}</div></div>
      <div class="right num"><div>${money(r.a.price, r.a.currency)}</div>
        <div class="small ${cls(r.a.dayChangePct)}">${signed(r.a.dayChangePct)}</div></div>
      <div class="meta num"><span>${fmt(r.qty, r.qty % 1 ? 4 : 0)} units · ${money(r.value, r.a.currency)} ·
        <span class="${cls(r.pl)}">${signed(r.plPct)}</span></span>${badge(r.a.signal.action)}</div>
    </div>`;
  }

  const withW = p.rows.filter(r => r.weight != null).sort((a, b) => b.weight - a.weight);
  if (withW.length) {
    h += `<div class="card"><h2>Allocation</h2>` + withW.map(r =>
      `<div class="alloc-row"><span>${esc(r.symbol)}</span><div class="alloc-bar"><span style="width:${r.weight.toFixed(1)}%"></span></div>
       <span class="num" style="text-align:right">${fmt(r.weight, 1)}%</span></div>`).join("") + `</div>`;
  }
  h += `<p class="note">Prices: ${esc(state.data.source)}, market close of ${esc(lastClose())}. They refresh automatically once a day after the US close, or when you tap Update. Tap a holding for details.</p>`;
  return h;
}

function renderDetail(sym) {
  const a = state.data?.assets?.[sym];
  setHeader(sym, true);
  if (!a) return `<div class="card">No data for ${esc(sym)}.</div>`;
  const pos = positions().rows.find(r => r.symbol === sym && !r.missing);
  const i = a.indicators, s = a.signal;
  let h = "";
  if (a.stale) h += `<div class="banner">This data is from an earlier update (latest fetch failed).</div>`;

  h += `<div class="card">
    <div class="muted small">${esc(a.name)}${a.sector ? " · " + esc(a.sector) : ""}</div>
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <div style="font-size:26px;font-weight:700" class="num">${money(a.price, a.currency)}</div>
      <div class="num ${cls(a.dayChangePct)}">${signed(a.dayChangePct)}</div>
    </div>
    <div class="muted small">Close of ${esc(a.asOf)}</div>
    <div class="ranges" style="margin-top:10px">${[[21, "1M"], [63, "3M"], [126, "6M"], [260, "1Y"]].map(([n, l]) =>
      `<button data-range="${n}" class="${state.range === n ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="chart-wrap" id="chart"></div>
    <div class="legend"><span><i style="background:var(--series-1)"></i>Price</span>
      <span><i style="background:var(--series-2)"></i>50-day average</span>
      <span><i style="background:var(--series-3)"></i>200-day average</span></div>
  </div>`;

  if (pos) {
    h += `<div class="card"><h2>Your position</h2><div class="stats num">
      <div><span class="muted">Quantity</span><span>${fmt(pos.qty, pos.qty % 1 ? 4 : 0)}</span></div>
      <div><span class="muted">Avg buy price</span><span>${money(pos.cost, a.currency)}</span></div>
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
    <div><span class="muted">52w high</span><span>${fmt(i.high52w)}</span></div>
    <div><span class="muted">52w low</span><span>${fmt(i.low52w)}</span></div>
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
    const u = safeUrl(n.url);
    const title = u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n.title)}</a>` : `<b>${esc(n.title)}</b>`;
    return `<div class="news-item">${withSym ? `<span class="small muted">${esc(withSym(n))} · </span>` : ""}${title}
      <div class="small muted">${esc(n.publisher || "")}${n.time ? " · " + esc(ago(n.time)) : ""}</div>
      ${n.summary ? `<p>${esc(n.summary)}</p>` : ""}</div>`;
  }).join("");
}

function renderNews() {
  setHeader("News", false);
  if (!state.data) return banners();
  const syms = [...new Set(state.holdings.map(h => h.symbol))];
  const all = [];
  syms.forEach(sym => (state.data.assets[sym]?.news || []).forEach(n => all.push({ ...n, sym })));
  all.sort((a, b) => new Date(b.time || 0) - new Date(a.time || 0));
  const seen = new Set();
  const uniq = all.filter(n => !seen.has(n.title) && seen.add(n.title));
  return banners() + `<div class="card"><h2>Latest on your holdings</h2>${newsList(uniq.slice(0, 40), n => n.sym) || '<p class="muted">No news.</p>'}</div>`;
}

function renderHoldings() {
  setHeader("My holdings", false);
  const known = Object.values(state.data?.assets || {});
  const opts = cur => known.map(a => `<option value="${esc(a.symbol)}" ${a.symbol === cur ? "selected" : ""}>${esc(a.symbol)} – ${esc(a.name)}</option>`).join("")
    + (cur && !known.find(a => a.symbol === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)} (no data yet)</option>` : "");
  let h = banners() + `<div class="card"><h2>Your holdings</h2>
    <p class="small muted" style="margin-top:0">Saved only on this phone. Avg price is in the asset's own currency.</p>`;
  state.holdings.forEach((x, idx) => {
    h += `<form class="hold-row" data-idx="${idx}">
      <div><label>Symbol</label><select name="symbol">${opts(x.symbol)}</select></div>
      <div><label>Quantity</label><input name="qty" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.qty)}"></div>
      <div><label>Avg buy price</label><input name="cost" type="number" step="any" min="0" inputmode="decimal" value="${esc(x.cost)}"></div>
      <button type="button" class="btn danger" data-del="${idx}" aria-label="Remove">✕</button>
    </form>`;
  });
  h += `<div class="btn-row"><button class="btn ghost" id="add">+ Add holding</button><button class="btn" id="save">Save</button>
    ${state.isExample ? `<button class="btn ghost" id="clear">Clear examples</button>` : ""}</div>
    <p class="note">Symbol not in the list? Tell Claude which ones you own (for example "AAPL" or "2222.SR" for Aramco) and it will add them to the tracker.</p></div>`;
  return h;
}

function renderSettings() {
  setHeader("Settings", false);
  const c = getCfg();
  return `<div class="card"><h2>Update button</h2>
    <p class="small muted" style="margin-top:0">Without a key, Update loads the latest saved closing prices. With a GitHub key, Update fetches fresh prices right away. The key is saved only on this phone.</p>
    <label>GitHub repo (username/name)</label><input id="cfg-repo" value="${esc(c.repo)}" placeholder="username/portfolio" autocapitalize="off" autocorrect="off">
    <label style="margin-top:8px">GitHub key (token)</label><input id="cfg-token" type="password" value="${esc(c.token)}" placeholder="github_pat_…" autocapitalize="off" autocorrect="off">
    <div class="btn-row"><button class="btn" id="cfg-save">Save</button>${c.token ? `<button class="btn ghost" id="cfg-clear">Remove key</button>` : ""}</div>
  </div>` + renderAbout();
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
  const series = [["close", "var(--series-1)"], ["sma50", "var(--series-2)"], ["sma200", "var(--series-3)"]]
    .map(([k, c]) => ({ k, c, v: H[k].slice(start) }));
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
    <text x="${W - R + 4}" y="${y(t) + 4}" font-size="10" fill="var(--text-2)">${fmt(t, t >= 1000 ? 0 : 2)}</text>`; });
  [0, n - 1].forEach((idx, j) => svg += `<text x="${x(idx)}" y="${Ht - 5}" font-size="10" fill="var(--text-2)" text-anchor="${j ? "end" : "start"}">${esc(dates[idx])}</text>`);
  series.slice().reverse().forEach(s => svg += `<path d="${path(s.v)}" fill="none" stroke="${s.c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
  svg += `<line id="xh" y1="${T}" y2="${Ht - B}" stroke="var(--text-2)" stroke-width="1" visibility="hidden"/>
    <circle id="xd" r="4" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2" visibility="hidden"/>
    <rect id="hit" x="0" y="0" width="${W}" height="${Ht}" fill="transparent"/></svg><div class="tip" id="tip"></div>`;
  el.innerHTML = svg;

  const svgEl = el.querySelector("svg"), tip = $("#tip"), xh = $("#xh"), xd = $("#xd");
  const move = ev => {
    const pt = ev.touches ? ev.touches[0] : ev, r = svgEl.getBoundingClientRect();
    const sx = (pt.clientX - r.left) / r.width * W;
    const idx = Math.max(0, Math.min(n - 1, Math.round((sx - L) / (W - L - R) * (n - 1))));
    const c = series[0].v[idx]; if (c == null) return;
    xh.setAttribute("x1", x(idx)); xh.setAttribute("x2", x(idx)); xh.setAttribute("visibility", "visible");
    xd.setAttribute("cx", x(idx)); xd.setAttribute("cy", y(c)); xd.setAttribute("visibility", "visible");
    tip.innerHTML = `<b>${esc(dates[idx])}</b><br>Price ${fmt(c)}<br>50-day ${fmt(series[1].v[idx])}<br>200-day ${fmt(series[2].v[idx])}`;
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
  else view.innerHTML = ({ portfolio: renderPortfolio, news: renderNews, holdings: renderHoldings, settings: renderSettings })[state.tab]();
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === state.tab && !state.detail));
  if (state.detail && state.data?.assets?.[state.detail]) drawChart();
}

function readForms() {
  document.querySelectorAll("form.hold-row").forEach(f => {
    const i = +f.dataset.idx;
    state.holdings[i] = { symbol: f.symbol.value, qty: parseFloat(f.qty.value) || 0, cost: parseFloat(f.cost.value) || 0 };
  });
}

document.addEventListener("click", e => {
  const t = e.target.closest("button, .holding");
  if (!t) return;
  if (t.matches(".tabs button")) { state.tab = t.dataset.tab; state.detail = null; render(); window.scrollTo(0, 0); }
  else if (t.id === "back") { state.detail = null; render(); }
  else if (t.matches(".holding")) { state.detail = t.dataset.sym; render(); window.scrollTo(0, 0); }
  else if (t.dataset.range) { state.range = +t.dataset.range; render(); }
  else if (t.id === "add") { readForms(); const first = Object.keys(state.data?.assets || {})[0] || ""; state.holdings.push({ symbol: first, qty: 0, cost: 0 }); render(); }
  else if (t.dataset.del != null) { readForms(); state.holdings.splice(+t.dataset.del, 1); render(); }
  else if (t.id === "save") { readForms(); state.holdings = state.holdings.filter(h => h.symbol && h.qty > 0); saveHoldings(); state.tab = "portfolio"; render(); }
  else if (t.id === "clear") { state.holdings = []; saveHoldings(); render(); }
  else if (t.id === "refresh") updatePrices();
  else if (t.id === "cfg-save") {
    localStorage.setItem(CFG_KEY, JSON.stringify({ repo: $("#cfg-repo").value.trim(), token: $("#cfg-token").value.trim() }));
    setStatus("Settings saved.", "ok"); setTimeout(() => setStatus(""), 3000); render();
  }
  else if (t.id === "cfg-clear") { const c = getCfg(); localStorage.setItem(CFG_KEY, JSON.stringify({ repo: c.repo, token: "" })); render(); }
});

(async function init() {
  loadHoldings();
  render();
  await loadData();
  render();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  // Refresh data when the app comes back to the foreground
  document.addEventListener("visibilitychange", async () => { if (!document.hidden) { await loadData(); render(); } });
})();
