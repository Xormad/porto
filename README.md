# Portfolio Tracker (phone web app)

- `index.html`, `style.css`, `app.js`: the app. Holdings are stored only on your phone.
- `symbols.json`: which tickers to track. Add a line to track a new one (Yahoo Finance symbols, e.g. `AAPL`, `GC=F` gold, `2222.SR` Aramco).
- `scripts/update_data.py`: downloads prices, news and computes signals into `data/data.json`.
- `.github/workflows/update-data.yml`: runs that script once a day after the US market close, and on demand from the Update button (free on GitHub).

Hosting: GitHub Pages, deployed by the same workflow (Settings > Pages > Source: GitHub Actions).
