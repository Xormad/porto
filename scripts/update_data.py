"""Fetch market data for every symbol in symbols.json and write data/data.json.

Runs on GitHub Actions on a schedule. No API key needed (uses Yahoo Finance via yfinance).
Every number the app shows comes from this file, and every signal shows its inputs.
"""
import datetime as dt
import json
import math
import pathlib
import re
import sys

import pandas as pd

ROOT = pathlib.Path(__file__).resolve().parent.parent
SYMBOLS_FILE = ROOT / "symbols.json"
OUT_FILE = ROOT / "data" / "data.json"


# ---------- indicators ----------

def sma(s: pd.Series, n: int) -> pd.Series:
    return s.rolling(n).mean()


def ema(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(span=n, adjust=False).mean()


def rsi(s: pd.Series, n: int = 14) -> pd.Series:
    """Wilder's RSI."""
    d = s.diff()
    gain = d.clip(lower=0).ewm(alpha=1 / n, adjust=False, min_periods=n).mean()
    loss = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False, min_periods=n).mean()
    rs = gain / loss
    return 100 - 100 / (1 + rs)


def pct(a, b):
    if a is None or b is None or b == 0 or any(map(_isnan, (a, b))):
        return None
    return (a / b - 1) * 100


def _isnan(x):
    return isinstance(x, float) and math.isnan(x)


def num(x, nd=2):
    if x is None:
        return None
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    if math.isnan(x) or math.isinf(x):
        return None
    return round(x, nd)


def ret_over(close: pd.Series, days: int):
    if len(close) <= days:
        return None
    return pct(close.iloc[-1], close.iloc[-1 - days])


def analyze(close: pd.Series) -> dict:
    """Compute indicators and a transparent score from daily closes."""
    close = close.dropna()
    last = float(close.iloc[-1])
    s50, s200 = sma(close, 50), sma(close, 200)
    r = rsi(close)
    macd_line = ema(close, 12) - ema(close, 26)
    macd_sig = ema(macd_line, 9)
    daily = close.pct_change().dropna()
    year = close.iloc[-252:]

    ind = {
        "sma50": num(s50.iloc[-1]),
        "sma200": num(s200.iloc[-1]),
        "rsi14": num(r.iloc[-1], 1),
        "macd": num(macd_line.iloc[-1], 3),
        "macdSignal": num(macd_sig.iloc[-1], 3),
        "ret1w": num(ret_over(close, 5)),
        "ret1m": num(ret_over(close, 21)),
        "ret3m": num(ret_over(close, 63)),
        "ret1y": num(ret_over(close, 252)),
        "high52w": num(year.max()),
        "low52w": num(year.min()),
        "fromHigh52w": num(pct(last, year.max())),
        "volatility": num(daily.iloc[-252:].std() * math.sqrt(252) * 100, 1) if len(daily) > 20 else None,
        "maxDrawdown1y": num(((year / year.cummax()) - 1).min() * 100, 1),
    }

    factors = []

    def add(name, value, points, why):
        factors.append({"name": name, "value": value, "points": points, "why": why})

    if ind["sma200"] is not None:
        d = pct(last, ind["sma200"])
        add("Price vs 200-day average", f"{d:+.1f}%", 1 if d > 0 else -1,
            "Above = long-term uptrend" if d > 0 else "Below = long-term downtrend")
    if ind["sma50"] is not None and ind["sma200"] is not None:
        up = ind["sma50"] > ind["sma200"]
        add("50-day vs 200-day average", f"{ind['sma50']:,.2f} vs {ind['sma200']:,.2f}", 1 if up else -1,
            "50 above 200 (\"golden cross\" zone)" if up else "50 below 200 (\"death cross\" zone)")
    if ind["sma50"] is not None:
        d = pct(last, ind["sma50"])
        add("Price vs 50-day average", f"{d:+.1f}%", 1 if d > 0 else -1,
            "Above = medium-term uptrend" if d > 0 else "Below = medium-term downtrend")
    if ind["rsi14"] is not None:
        v = ind["rsi14"]
        if v < 30:
            p, why = 1, "Under 30 = oversold, bounce more likely"
        elif v > 70:
            p, why = -1, "Over 70 = overbought, pullback more likely"
        else:
            p, why = 0, "Between 30 and 70 = neutral"
        add("RSI (14-day momentum)", f"{v:.1f}", p, why)
    if ind["macd"] is not None and ind["macdSignal"] is not None:
        up = ind["macd"] > ind["macdSignal"]
        add("MACD vs signal line", f"{ind['macd']:.2f} vs {ind['macdSignal']:.2f}", 1 if up else -1,
            "MACD above signal = momentum turning up" if up else "MACD below signal = momentum turning down")
    if ind["ret3m"] is not None:
        v = ind["ret3m"]
        p = 1 if v > 5 else -1 if v < -5 else 0
        add("3-month return", f"{v:+.1f}%", p,
            "Over +5% = positive momentum" if p > 0 else "Under -5% = negative momentum" if p < 0 else "Within ±5% = flat")

    score = sum(f["points"] for f in factors)
    max_score = len(factors)
    if max_score < 4:
        action = "NOT ENOUGH DATA"
    elif score >= 3:
        action = "BUY"
    elif score <= -3:
        action = "SELL"
    else:
        action = "HOLD"

    return {"indicators": ind, "signal": {"action": action, "score": score, "max": max_score, "factors": factors}}


def summary_text(name: str, price: float, ccy: str, day_pct, a: dict) -> str:
    """Plain-English explanation built only from the numbers above."""
    i = a["indicators"]
    parts = [f"{name} is at {price:,.2f} {ccy}"]
    if day_pct is not None:
        parts[0] += f", {'up' if day_pct >= 0 else 'down'} {abs(day_pct):.1f}% on the last trading day"
    parts[0] += "."
    moves = [(k, lbl) for k, lbl in (("ret1m", "1 month"), ("ret3m", "3 months"), ("ret1y", "1 year")) if i[k] is not None]
    if moves:
        parts.append("Change over " + ", ".join(f"{lbl}: {i[k]:+.1f}%" for k, lbl in moves) + ".")
    if i["sma200"]:
        d = pct(price, i["sma200"])
        parts.append(f"It trades {abs(d):.1f}% {'above' if d >= 0 else 'below'} its 200-day average, "
                     f"so the long-term trend is {'up' if d >= 0 else 'down'}.")
    if i["fromHigh52w"] is not None:
        parts.append(f"It is {abs(i['fromHigh52w']):.1f}% below its 52-week high of {i['high52w']:,.2f}."
                     if i["fromHigh52w"] < -0.5 else "It is at or near its 52-week high.")
    if i["rsi14"] is not None:
        v = i["rsi14"]
        state = "overbought (risk of a pullback)" if v > 70 else "oversold (could bounce)" if v < 30 else "neutral"
        parts.append(f"Short-term momentum (RSI {v:.0f}) is {state}.")
    if i["volatility"] is not None:
        v = i["volatility"]
        lvl = "low" if v < 15 else "moderate" if v < 30 else "high" if v < 50 else "very high"
        parts.append(f"Volatility is {lvl} ({v:.0f}% a year); its worst drop in the past year was {abs(i['maxDrawdown1y']):.0f}%.")
    return " ".join(parts)


def first_sentences(text, n=2):
    if not text:
        return None
    s = re.split(r"(?<=[.!?])\s+", text.strip())
    return " ".join(s[:n])


def parse_news(items, limit=6):
    out = []
    for it in items or []:
        c = it.get("content", it) if isinstance(it, dict) else {}
        title = c.get("title")
        if not title:
            continue
        url = (c.get("clickThroughUrl") or {}).get("url") or (c.get("canonicalUrl") or {}).get("url") or c.get("link")
        prov = c.get("provider") or {}
        publisher = prov.get("displayName") if isinstance(prov, dict) else c.get("publisher")
        when = c.get("pubDate") or c.get("displayTime") or c.get("providerPublishTime")
        if isinstance(when, (int, float)):
            when = dt.datetime.fromtimestamp(when, dt.timezone.utc).isoformat()
        if url and not str(url).startswith("https://"):
            url = None
        out.append({
            "title": title,
            "summary": c.get("summary") or c.get("description"),
            "publisher": publisher,
            "time": when,
            "url": url,
        })
        if len(out) >= limit:
            break
    return out


# ---------- fetching ----------

def fetch_symbol(yf, entry: dict) -> dict:
    sym = entry["symbol"]
    t = yf.Ticker(sym)
    hist = t.history(period="2y", interval="1d", auto_adjust=True)
    if hist is None or hist.empty:
        raise RuntimeError("no price history returned")
    close = hist["Close"].dropna()

    info = {}
    try:
        info = t.info or {}
    except Exception as e:  # info is optional
        print(f"  {sym}: info failed: {e}", file=sys.stderr)

    ccy = info.get("currency") or entry.get("currency") or "USD"
    price = float(close.iloc[-1])
    prev = float(close.iloc[-2]) if len(close) > 1 else None
    day_pct = pct(price, prev)
    a = analyze(close)
    name = entry.get("name") or info.get("shortName") or sym

    news = []
    try:
        news = parse_news(t.get_news(count=8))
    except Exception as e:
        print(f"  {sym}: news failed: {e}", file=sys.stderr)

    year = close.iloc[-260:]
    return {
        "symbol": sym,
        "name": name,
        "type": entry.get("type", "stock"),
        "currency": ccy,
        "price": num(price, 4),
        "prevClose": num(prev, 4),
        "dayChangePct": num(day_pct),
        "asOf": close.index[-1].strftime("%Y-%m-%d"),
        "about": first_sentences(info.get("longBusinessSummary")) or entry.get("about"),
        "sector": info.get("sector"),
        "peRatio": num(info.get("trailingPE")),
        "marketCap": info.get("marketCap"),
        "summary": summary_text(name, price, ccy, day_pct, a),
        **a,
        "history": {
            "dates": [d.strftime("%Y-%m-%d") for d in year.index],
            "close": [num(v, 4) for v in year.values],
            "sma50": [num(v, 4) for v in sma(close, 50).iloc[-260:].values],
            "sma200": [num(v, 4) for v in sma(close, 200).iloc[-260:].values],
        },
        "news": news,
    }


def fetch_fx(yf, currencies):
    """Rates to convert each currency to USD."""
    rates = {"USD": 1.0}
    for c in sorted(set(currencies) - {"USD"}):
        try:
            h = yf.Ticker(f"{c}USD=X").history(period="5d")
            rates[c] = num(float(h["Close"].dropna().iloc[-1]), 6)
        except Exception as e:
            print(f"FX {c} failed: {e}", file=sys.stderr)
    return rates


def main():
    import yfinance as yf

    symbols = json.loads(SYMBOLS_FILE.read_text())
    assets, errors = {}, {}
    for entry in symbols:
        sym = entry["symbol"]
        print(f"Fetching {sym}")
        try:
            assets[sym] = fetch_symbol(yf, entry)
        except Exception as e:
            print(f"  {sym}: FAILED: {e}", file=sys.stderr)
            errors[sym] = str(e)

    # Keep the last good data for any symbol that failed this run
    if OUT_FILE.exists():
        try:
            old = json.loads(OUT_FILE.read_text()).get("assets", {})
            for sym in errors:
                if sym in old:
                    assets[sym] = {**old[sym], "stale": True}
        except Exception:
            pass

    out = {
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "source": "Yahoo Finance (via yfinance)",
        "fx": fetch_fx(yf, [a["currency"] for a in assets.values()]),
        "assets": assets,
        "errors": errors,
    }
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    print(f"Wrote {OUT_FILE} with {len(assets)} assets, {len(errors)} errors")
    if not assets:
        sys.exit(1)


if __name__ == "__main__":
    main()
