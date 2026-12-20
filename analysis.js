"use strict";
/* Indicators, signal score and plain-English summary, computed from daily closes.
   Used for both the nightly data and fresh prices from the Update button. */

const Analysis = (() => {
  const last = a => a[a.length - 1];
  const pct = (a, b) => (a == null || b == null || !b) ? null : (a / b - 1) * 100;

  function sma(v, n) {
    const out = new Array(v.length).fill(null); let s = 0;
    for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) out[i] = s / n; }
    return out;
  }
  function ema(v, n) {
    const k = 2 / (n + 1), out = []; let e = v[0];
    v.forEach((x, i) => { e = i ? x * k + e * (1 - k) : x; out.push(e); });
    return out;
  }
  // Wilder's RSI (same as pandas ewm(alpha=1/n, adjust=False, min_periods=n))
  function rsi(v, n = 14) {
    let g = 0, l = 0, out = new Array(v.length).fill(null);
    for (let i = 1; i < v.length; i++) {
      const d = v[i] - v[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i === 1) { g = up; l = dn; } else { g = g + (up - g) / n; l = l + (dn - l) / n; }
      if (i >= n) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }
  const retOver = (c, days) => c.length > days ? pct(last(c), c[c.length - 1 - days]) : null;

  function analyze(close) {
    const c = close.filter(x => x != null);
    const price = last(c);
    const s50 = sma(c, 50), s200 = sma(c, 200), r = rsi(c);
    const e12 = ema(c, 12), e26 = ema(c, 26), macdLine = e12.map((x, i) => x - e26[i]);
    const macdSig = ema(macdLine, 9);
    const year = c.slice(-252);
    const daily = c.slice(1).map((x, i) => x / c[i] - 1).slice(-252);
    const mean = daily.reduce((s, x) => s + x, 0) / (daily.length || 1);
    const sd = Math.sqrt(daily.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(daily.length - 1, 1));
    let peak = -Infinity, mdd = 0;
    year.forEach(x => { peak = Math.max(peak, x); mdd = Math.min(mdd, x / peak - 1); });
    const hi = Math.max(...year), lo = Math.min(...year);

    const ind = {
      sma50: last(s50), sma200: last(s200), rsi14: last(r),
      macd: last(macdLine), macdSignal: last(macdSig),
      ret1w: retOver(c, 5), ret1m: retOver(c, 21), ret3m: retOver(c, 63), ret1y: retOver(c, 252),
      high52w: hi, low52w: lo, fromHigh52w: pct(price, hi),
      volatility: daily.length > 20 ? sd * Math.sqrt(252) * 100 : null,
      maxDrawdown1y: mdd * 100,
    };

    const dp = Math.abs(price) < 10 ? 3 : 2; // more decimals for low-priced assets (e.g. Kuwait stocks)
    const f2 = x => x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
    const sig3 = x => Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(2);
    const sg = (x, d = 1) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(d);
    const factors = [];
    const add = (name, value, points, why) => factors.push({ name, value, points, why });
    if (ind.sma200 != null) {
      const d = pct(price, ind.sma200);
      add("Price vs 200-day average", sg(d) + "%", d > 0 ? 1 : -1, d > 0 ? "Above = long-term uptrend" : "Below = long-term downtrend");
    }
    if (ind.sma50 != null && ind.sma200 != null) {
      const up = ind.sma50 > ind.sma200;
      add("50-day vs 200-day average", `${f2(ind.sma50)} vs ${f2(ind.sma200)}`, up ? 1 : -1,
        up ? "50 above 200 (\"golden cross\" zone)" : "50 below 200 (\"death cross\" zone)");
    }
    if (ind.sma50 != null) {
      const d = pct(price, ind.sma50);
      add("Price vs 50-day average", sg(d) + "%", d > 0 ? 1 : -1, d > 0 ? "Above = medium-term uptrend" : "Below = medium-term downtrend");
    }
    if (ind.rsi14 != null) {
      const v = ind.rsi14;
      const [p, why] = v < 30 ? [1, "Under 30 = oversold, bounce more likely"] : v > 70 ? [-1, "Over 70 = overbought, pullback more likely"] : [0, "Between 30 and 70 = neutral"];
      add("RSI (14-day momentum)", v.toFixed(1), p, why);
    }
    if (c.length >= 35) {
      const up = ind.macd > ind.macdSignal;
      add("MACD vs signal line", `${sig3(ind.macd)} vs ${sig3(ind.macdSignal)}`, up ? 1 : -1,
        up ? "MACD above signal = momentum turning up" : "MACD below signal = momentum turning down");
    }
    if (ind.ret3m != null) {
      const v = ind.ret3m, p = v > 5 ? 1 : v < -5 ? -1 : 0;
      add("3-month return", sg(v) + "%", p, p > 0 ? "Over +5% = positive momentum" : p < 0 ? "Under -5% = negative momentum" : "Within ±5% = flat");
    }
    const score = factors.reduce((s, f) => s + f.points, 0), max = factors.length;
    const action = max < 4 ? "NOT ENOUGH DATA" : score >= 3 ? "BUY" : score <= -3 ? "SELL" : "HOLD";
    return { indicators: ind, signal: { action, score, max, factors }, sma50: s50, sma200: s200 };
  }

  function summary(name, price, ccy, dayPct, ind) {
    const parts = [`${name} is at ${price.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${ccy}` +
      (dayPct != null ? `, ${dayPct >= 0 ? "up" : "down"} ${Math.abs(dayPct).toFixed(1)}% on the last trading day.` : ".")];
    const moves = [["ret1m", "1 month"], ["ret3m", "3 months"], ["ret1y", "1 year"]].filter(([k]) => ind[k] != null);
    if (moves.length) parts.push("Change over " + moves.map(([k, l]) => `${l}: ${ind[k] >= 0 ? "+" : "−"}${Math.abs(ind[k]).toFixed(1)}%`).join(", ") + ".");
    if (ind.sma200) {
      const d = pct(price, ind.sma200);
      parts.push(`It trades ${Math.abs(d).toFixed(1)}% ${d >= 0 ? "above" : "below"} its 200-day average, so the long-term trend is ${d >= 0 ? "up" : "down"}.`);
    }
    if (ind.fromHigh52w != null)
      parts.push(ind.fromHigh52w < -0.5 ? `It is ${Math.abs(ind.fromHigh52w).toFixed(1)}% below its 52-week high of ${ind.high52w.toLocaleString("en-US", { maximumFractionDigits: 3 })}.` : "It is at or near its 52-week high.");
    if (ind.rsi14 != null) {
      const v = ind.rsi14;
      parts.push(`Short-term momentum (RSI ${v.toFixed(0)}) is ${v > 70 ? "overbought (risk of a pullback)" : v < 30 ? "oversold (could bounce)" : "neutral"}.`);
    }
    if (ind.volatility != null) {
      const v = ind.volatility, lvl = v < 15 ? "low" : v < 30 ? "moderate" : v < 50 ? "high" : "very high";
      parts.push(`Volatility is ${lvl} (${v.toFixed(0)}% a year); its worst drop in the past year was ${Math.abs(ind.maxDrawdown1y).toFixed(0)}%.`);
    }
    return parts.join(" ");
  }

  /* Fill in everything the screens need from an asset's raw history. */
  function enrich(a) {
    const H = a.history; if (!H || !H.close || H.close.length < 2) return a;
    const c = H.close, price = last(c), prev = c[c.length - 2];
    const res = analyze(c);
    const dayChangePct = pct(price, prev);
    return { ...a, price, prevClose: prev, dayChangePct, asOf: last(H.dates), indicators: res.indicators, signal: res.signal,
      chart: { sma50: res.sma50, sma200: res.sma200 }, summary: summary(a.name, price, a.currency, dayChangePct, res.indicators) };
  }

  return { sma, ema, rsi, analyze, summary, enrich };
})();
if (typeof module !== "undefined") module.exports = Analysis;
