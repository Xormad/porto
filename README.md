# Portfolio Tracker (phone web app)

- `index.html`, `style.css`, `app.js`: the app. Holdings are stored only on your phone.
- `symbols.json`: which tickers to track. Add a line to track a new one (Yahoo Finance symbols, e.g. `AAPL`, `GC=F` gold, `2222.SR` Aramco).
- `scripts/update_data.py`: downloads prices, news and computes signals into `data/data.json`.
- `.github/workflows/update-data.yml`: runs that script after the Kuwait close (1:45 PM Riyadh, Sun-Thu) and the US close (1:30 AM Riyadh, Mon-Fri), then publishes the site.
- `worker/`: Cloudflare price relay used by the Update button (deployed by `.github/workflows/deploy-relay.yml`).
- `analysis.js`: indicators, signals and summaries (runs in the app).

Hosting: GitHub Pages, deployed by the same workflow (Settings > Pages > Source: GitHub Actions).
