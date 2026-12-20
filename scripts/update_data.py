"""Fetch market data for every symbol in symbols.json and write data/data.json.

Runs on GitHub Actions on a schedule. No API key needed (uses Yahoo Finance via yfinance).
This file stores raw prices, news and company info. The app computes all indicators
and signals itself (app.js), so the same math is used for nightly data and the Update button.
"""
import datetime as dt
import json
import math
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SYMBOLS_FILE = ROOT / "symbols.json"
OUT_FILE = ROOT / "data" / "data.json"
HISTORY_DAYS = 520  # enough for a 200-day average across a 1-year chart

# Yahoo quotes some markets in a sub-unit (e.g. Kuwait in fils). Convert to the main unit.
SUBUNITS = {"KWF": ("KWD", 1000), "GBp": ("GBP", 100), "GBX": ("GBP", 100), "ZAc": ("ZAR", 100), "ILA": ("ILS", 100)}
# Exchange rates always included, so manually entered assets in these currencies convert too.
FX_ALWAYS = ["KWD", "SAR", "AED", "EUR", "GBP", "QAR", "BHD"]


def num(x, nd=4):
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    if math.isnan(x) or math.isinf(x):
        return None
    return round(x, nd)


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
        thumb = None
        t = c.get("thumbnail") or {}
        for r in t.get("resolutions") or []:
            if r.get("tag") == "170x128":
                thumb = r.get("url")
        thumb = thumb or t.get("originalUrl")
        if thumb and not str(thumb).startswith("https://"):
            thumb = None
        out.append({"title": title, "summary": c.get("summary") or c.get("description"),
                    "publisher": publisher, "time": when, "url": url, "thumb": thumb})
        if len(out) >= limit:
            break
    return out


def fetch_symbol(yf, entry: dict) -> dict:
    sym = entry["symbol"]
    t = yf.Ticker(sym)
    hist = t.history(period="3y", interval="1d", auto_adjust=True)
    if hist is None or hist.empty:
        raise RuntimeError("no price history returned")
    close = hist["Close"].dropna().iloc[-HISTORY_DAYS:]

    info = {}
    try:
        info = t.info or {}
    except Exception as e:  # info is optional
        print(f"  {sym}: info failed: {e}", file=sys.stderr)

    ccy = info.get("currency") or (t.history_metadata or {}).get("currency") or entry.get("currency") or "USD"
    factor = 1
    if ccy in SUBUNITS:
        ccy, factor = SUBUNITS[ccy]

    news = []
    try:
        news = parse_news(t.get_news(count=8))
    except Exception as e:
        print(f"  {sym}: news failed: {e}", file=sys.stderr)

    return {
        "symbol": sym,
        "name": entry.get("name") or info.get("shortName") or sym,
        "type": entry.get("type", "stock"),
        "currency": ccy,
        "about": first_sentences(info.get("longBusinessSummary")) or entry.get("about"),
        "sector": info.get("sector"),
        "peRatio": num(info.get("trailingPE"), 2),
        "history": {
            "dates": [d.strftime("%Y-%m-%d") for d in close.index],
            "close": [num(v / factor) for v in close.values],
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
                if sym in old and "history" in old[sym]:
                    assets[sym] = {**old[sym], "stale": True}
        except Exception:
            pass

    out = {
        "version": 2,
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "source": "Yahoo Finance",
        "fx": fetch_fx(yf, [a["currency"] for a in assets.values()] + FX_ALWAYS),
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
