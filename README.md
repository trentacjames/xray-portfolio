# Xray: see inside your ETFs

**Live app:** [xray-portfolio.vercel.app](https://xray-portfolio.vercel.app)

<img src="docs/dashboard.png" width="800" alt="Xray overview: portfolio value, data rating and three insights, a heat map of your biggest companies, then asset class, sector and currency charts">

## The problem

An ETF is a basket of companies, but your broker only shows you the basket. Own a few "different" ETFs and you may be holding the same big companies several times over without knowing it.

Xray opens every fund you hold, adds your direct shares and cash, and shows what you really own.

## How to use it

<img src="docs/welcome.png" width="420" alt="Welcome panel: Add, X-ray, Spot doubles">

1. **Add** your holdings: search a ticker and enter units, add cash, or upload a broker statement: a PDF (text or scanned) or up to 5 app screenshots (access code needed).
2. **X-ray:** the charts show your real split by asset class, sector and currency, plus a map of the companies you own most.
3. **Spot doubles:** click any company to see every way you own it, added up into one total.

<p>
  <img src="docs/stock-lookthrough.png" width="340" alt="Apple owned through VT, VOO, STXNDQ and STX500 plus directly, 9.9% of the portfolio in total">
  <img src="docs/etf-detail.png" width="340" alt="Satrix S&P 500 ETF (STX500): units, price, value, sector breakdown and top holdings">
</p>

No sign-up. Your portfolio is saved in your browser. First-time visitors see a demo portfolio; click **Start my own** to clear it.

## Features

**See what you really own**
- **Overview at a glance:** portfolio value, a data rating ("80% of your money has full look-through data") and three plain-language insights, such as your biggest company, your currency gap and your top sector.
- **Heat map** of your top 15 underlying companies: tile size is your estimated % of the portfolio, colour shows how many routes (funds plus direct shares) you own it through. Switch to a list view if you prefer.
- **Every route to a company:** click any company to see each fund and direct holding that gives you exposure, added up into one total.
- **Asset class, sector and currency charts.** Holdings with missing data show as **Limited data**, so the other slices aren't inflated.
- **Currency exposure two ways:** the currency you *bought in* versus the currency your money *really moves with*. Click any flow or bar to see the holdings behind it.

<img src="docs/charts.png" width="800" alt="Asset class donut, sector exposure bars, and a currency flow from bought-in currency (USD 51%, ZAR 49%) to underlying currency (USD 69%, TWD 9.1%, INR 6.8%)">

**Add and manage holdings**
- **Search and add** any ticker Yahoo Finance knows, or add cash in seven currencies.
- **Upload a statement:** one PDF (text or scanned) or up to 5 app screenshots of one account. AI reads it, the server checks every row, and you confirm the matched tickers, with the AI's match confidence shown, before anything is saved. Each upload goes into its own named account.

  <img src="docs/upload.png" width="560" alt="Upload a statement: privacy note, access code, account name, and a PDF or screenshots picker">
- **Holdings table** with a Full / Partial / Limited data badge per holding (hover to see what's missing), plus edit units, remove, view details and exclude from charts.
- **Live prices** on every visit, cached for 30 minutes, with a manual refresh button. Holdings that fail to refresh keep their last price and get a "stale price" badge.
- **Display currency:** see everything in USD, ZAR, GBP or EUR.
- **Export** your portfolio as JSON, or clear it and start again.
- **Works on phones** with a compact layout.

## How it's built

- **Front end** (`public/index.html`): HTML, CSS, JavaScript and Chart.js. Stores your portfolio in the browser and draws the charts. The Overview tab shows the portfolio value, a data rating (how much of your money has full look-through data) and three plain-language insights, then the heat map, the three charts and your top 5 holdings; the Holdings tab shows every holding with its data rating (Full / Partial / Limited). The look-through maths lives in `public/lookthrough.js`, which the tests also load:
  - **Sector exposure** uses each fund's published sector split, weighted by its share of your invested money (cash excluded). Holdings with no sector data show as **Limited data**, so the other sectors are not inflated.
  - **Top underlying holdings** add up each fund's top holdings plus every share you own directly. `NPN.JO` held directly and `NPN` inside a fund count as the same company.
  - **Currency exposure** is a small tile next to the pie charts: a flow diagram from the currency you bought in to the currency your money really moves with. Click a flow or bar to see the holdings behind it. *Bought in* is the currency you paid in. *Really exposed to* splits each holding by where its companies are based: cash by its own currency, shares by company country, funds by their country split (e.g. STXNDQ is bought in rand but is about 97% US). Funds, or parts of funds, without country data show as **Limited data**.
- **Server** (`src/`): Node.js and Express. Fetches market data from Yahoo Finance and handles statement uploads. Stores nothing.

```mermaid
flowchart LR
    B[Browser<br/>portfolio + maths] -->|tickers| S[Xray server]
    S <-->|prices, sectors, holdings, FX| Y[Yahoo Finance]
    B -->|PDF or screenshots + access code| S
    S <-->|statement text, or images| C[Claude AI]
    S -->|results| B
```

**Statement upload:** the server reads the PDF's text in memory, Claude turns it into a list of holdings, the server checks every row and matches it to a live ticker, and you confirm before anything is saved.

- **Text PDFs** send only the text, to a fast, cheap model (Claude Haiku).
- **Scanned PDFs and screenshots** send the file itself to a stronger model (Claude Sonnet). The browser shrinks screenshots first and re-saves them, which also strips location and phone details (EXIF).
- **Units can be fractional.** If a screenshot shows a value but no unit count, Xray works units out from the price shown, or from today's price once the ticker is matched, to 6 decimals. The review table shows where each number came from.

**You check before anything is saved.** In this example, a made-up statement uploaded to the live app, the AI flags in its own note what it had to guess. The server then marks rows it isn't sure of as **Check**, with the reason underneath:
- the matched fund trades in AUD but the statement is in rand, so it's probably the wrong fund
- today's price is 42% off the statement value, so check the units
- no ticker was printed, and units were worked out from today's price

Clean rows show **OK**. You can switch the ticker, edit units, untick a row or rename the account, then click **Add holdings**.

<img src="docs/upload-review.png" width="700" alt="Check the holdings: six rows from a made-up statement, three marked OK and three marked Check with reasons such as a currency mismatch, a 42% price gap and units worked out from today's price">

```
public/index.html   front end
public/lookthrough.js  sector and top-holdings maths (shared with tests)
src/server.js       market-data API
src/extract/        statement upload: access code, file checks, PDF text, Claude, checks, ticker matching
scripts/            eval-extract.js: compare screenshot vs PDF accuracy on your own statements (local only)
test/               automated tests (npm test)
docs/               screenshots
```

## API

| Endpoint | Sends | Gets back |
|---|---|---|
| `GET /api/search?q=` | search text | up to 8 matches: symbol, name, exchange, type |
| `GET /api/price/:ticker` | one ticker | name, price, currency; ETFs also get sector weights and top 15 holdings; shares get sector and country |
| `GET /api/prices?tickers=` | up to 50 tickers | a price per ticker, any it couldn't price, timestamp |
| `GET /api/fx?currencies=` | currency codes | each currency's value in USD |
| `POST /api/extract` | JSON `{ files: [{ data: base64 }] }`: one PDF (text or scanned, max 15 pages) or 1–5 PNG/JPEG/WebP screenshots, max 3MB total; or a raw PDF body. Plus `X-Access-Code` header | statement summary (platform, account type, date, total), input kind (`text`, `scan`, `images`) and one checked row per holding, with `unitsSource` (`printed`, `statement_price`, `live_price`) |
| `POST /api/extract/verify` | `X-Access-Code` header | `{ "ok": true }` or an error |

Example, `GET /api/price/VOO`:

```json
{ "ticker": "VOO", "name": "Vanguard S&P 500 ETF", "price": 512.3, "currency": "USD", "quoteType": "ETF",
  "sectorWeightings": { "Technology": 31.2 }, "topHoldings": [{ "symbol": "AAPL", "name": "Apple Inc", "pct": 7.1 }] }
```

## Security

- **Your data stays with you.** No accounts, no database. Holdings live in your browser; the market-data endpoints only see ticker symbols.
- **Uploads are locked and not kept.** Access code required (5 wrong tries = 15-minute lockout). Files are read in memory and discarded; only counts are logged. File types are checked from their contents, not their names. Text PDFs send Claude the text only; scans and screenshots send the image, with EXIF stripped in the browser. The output schema has no fields for account numbers or personal details.
- **Secrets stay on the server.** The Claude API key and access code live in Vercel settings, not in the code or the page.
- **Checked on the live site (20 Nov 2026):** server files (`/src/*.js`, `package.json`, `.env`, `.git`) return 404, and the page contains no keys. The front-end code is visible in any browser, as on every website, and holds nothing secret. The repo is public for the same reason; real statements never go in it.

## Run it locally

```bash
git clone https://github.com/trentacjames/xray-portfolio.git
cd xray-portfolio && npm install && npm start
```

For statement upload, set `ANTHROPIC_API_KEY` and `XRAY_UPLOAD_CODE` first. Optional: `XRAY_EXTRACT_MODEL` (text PDFs, default Haiku) and `XRAY_EXTRACT_MODEL_IMAGES` (scans and screenshots, default Sonnet). Tests: `npm test`.

## Limitations

- Looks through each ETF's top 15 holdings only, so figures are estimates.
- Some JSE ETFs use hand-entered data because Yahoo misclassifies them.
- Yahoo's data source is unofficial and can change without notice.
- Upload reads one account at a time. Screenshots and scans are read less reliably than text PDFs, so every row is marked for checking.
- Not financial advice.

## Roadmap

**Done**

- [x] Live price refresh on page load
- [x] PDF statement upload with AI extraction and checks
- [x] Heat map of top underlying holdings
- [x] Light "Clarity" redesign: overview with insights and data rating, holdings table instead of a sidebar
- [x] Honest sector chart (Unknown slice) and direct shares always in top holdings
- [x] Currency exposure: bought-in vs underlying currency, flow diagram tile
- [x] Welcome panel for new visitors
- [x] Screenshot and scanned-statement upload, with fractional units worked out from value and price
- [x] Click-through currency flows showing the holdings behind each one
- [x] Automated tests for the look-through maths and statement upload (58 tests)

**Next**

- [ ] More reliable South African ETF data (Satrix, Sygnia and others), updated from fund fact sheets (MDDs)
- [ ] Same ticker in more than one account
- [ ] Overlap summary: one table of the stocks you own through the most funds
- [ ] Look through more than each ETF's top 15 holdings

**Later**

- [ ] Bank and crypto statements, so you can see everything you own in one place

Built by [Trent James](https://github.com/trentacjames) with [Claude Code](https://www.anthropic.com/claude-code).
