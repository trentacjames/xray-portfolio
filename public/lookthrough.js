/* Look-through calculations, shared by the page (window.Lookthrough) and the
   Node tests (require). Pure functions: no DOM, no localStorage.

   Every function takes:
     holdings  the portfolio (ticker, units, currentPrice, currency, quoteType, ...)
     opts.valueOf(h)  value of a holding in the base currency
     opts.excluded    Set of tickers the user has excluded
*/
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Lookthrough = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Holdings, or parts of funds, we can't place: no sector data, no country data,
  // or a country we can't map to a currency
  const LIMITED = 'Limited data';
  const LIMITED_COLOR = '#C5CDD8';

  // "NPN.JO" and "NPN" are the same company: ETF holdings lists often drop the exchange suffix
  const baseTicker = t => String(t || '').trim().toUpperCase().replace(/\.[A-Z]{1,4}$/, '');

  const round = (v, dp) => parseFloat(v.toFixed(dp));

  function included(holdings, opts) {
    const excluded = opts.excluded || new Set();
    return holdings.filter(h => !excluded.has(h.ticker));
  }

  /* Sector exposure as % of invested assets (everything except cash).
     Holdings with no sector data go into a "Limited data" slice instead of being
     dropped, so the other sectors are not inflated.
     Returns { sector: { name: pct }, coveragePct, cashPct } */
  function calcSectorExposure(holdings, opts) {
    const rows = included(holdings, opts);
    const total = rows.reduce((s, h) => s + opts.valueOf(h), 0);
    const cash = rows.filter(h => h.quoteType === 'CASH').reduce((s, h) => s + opts.valueOf(h), 0);
    const invested = total - cash;
    if (!(invested > 0)) return { sector: {}, coveragePct: 0, cashPct: total > 0 ? 100 : 0 };

    const sector = {};
    let unknown = 0;
    for (const h of rows) {
      if (h.quoteType === 'CASH') continue;
      const value = opts.valueOf(h);
      const weights = h.sectorWeightings || (h.sector ? { [h.sector]: 100 } : null);
      const sum = weights ? Object.values(weights).reduce((s, v) => s + (v > 0 ? v : 0), 0) : 0;
      if (!sum) { unknown += value; continue; }
      // Scale each holding's own split to 100% (some sources leave out the fund's cash)
      for (const [name, pct] of Object.entries(weights)) {
        if (pct > 0) sector[name] = (sector[name] || 0) + value * pct / sum;
      }
    }
    if (unknown > 0) sector[LIMITED] = unknown;

    const pct = Object.entries(sector)
      .map(([k, v]) => [k, round(v / invested * 100, 1)])
      .sort((a, b) => (a[0] === LIMITED) - (b[0] === LIMITED) || b[1] - a[1]);
    return {
      sector: Object.fromEntries(pct),
      coveragePct: round((invested - unknown) / invested * 100, 1),
      cashPct: round(cash / total * 100, 1),
    };
  }

  /* Chart groups: small sectors fold into "Other"; "Limited data" is always its own
     grey slice, last. */
  function sectorGroups(sector, threshold = 2) {
    let other = 0;
    const groups = [];
    for (const [name, pct] of Object.entries(sector)) {
      if (name === LIMITED) continue;
      if (pct >= threshold) groups.push({ name, percentage: pct });
      else other += pct;
    }
    if (other > 0) groups.push({ name: 'Other', percentage: round(other, 1) });
    if (sector[LIMITED] > 0) groups.push({ name: LIMITED, percentage: sector[LIMITED], color: LIMITED_COLOR });
    return groups;
  }

  /* Biggest underlying companies, through ETFs and owned directly.
     Every directly owned share is included, even if no ETF holds it, and
     direct and ETF exposure to the same company merge (NPN.JO = NPN). */
  function calcTopHoldings(holdings, opts) {
    const limit = opts.limit ?? 15;
    const rows = included(holdings, opts);
    const total = rows.reduce((s, h) => s + opts.valueOf(h), 0);
    if (!(total > 0)) return [];

    const agg = {};
    const entry = (key, symbol, name) =>
      (agg[key] ||= { symbol, name, indirectPct: 0, directPct: 0, routes: [] });

    for (const h of rows) {
      if (!h.topHoldings?.length) continue;
      const w = opts.valueOf(h) / total;
      for (const th of h.topHoldings) {
        const key = th.symbol ? baseTicker(th.symbol) : `name:${String(th.name || '').toLowerCase()}`;
        const e = entry(key, th.symbol, th.name);
        e.indirectPct += w * th.pct;
        if (!e.routes.includes(h.ticker)) e.routes.push(h.ticker);
      }
    }

    for (const h of rows) {
      if (h.quoteType !== 'EQUITY') continue;
      const e = entry(baseTicker(h.ticker), h.ticker, h.name);
      e.symbol = h.ticker; // the ticker the user holds, so clicks find the holding
      if (!e.name) e.name = h.name;
      e.directPct += opts.valueOf(h) / total * 100;
      if (!e.routes.includes('Direct')) e.routes.push('Direct');
    }

    return Object.values(agg)
      .map(x => ({
        ...x,
        indirectPct: round(x.indirectPct, 2),
        directPct:   round(x.directPct, 2),
        totalPct:    round(x.indirectPct + x.directPct, 2),
      }))
      .sort((a, b) => b.totalPct - a.totalPct)
      .slice(0, limit);
  }


  /* ── Currency exposure ─────────────────────────────────────────────── */

  // Company country -> the currency its value moves with. Stable, so fine to keep in code.
  const EURO = ['Austria', 'Belgium', 'Croatia', 'Cyprus', 'Estonia', 'Finland', 'France', 'Germany', 'Greece',
    'Ireland', 'Italy', 'Latvia', 'Lithuania', 'Luxembourg', 'Malta', 'Netherlands', 'Portugal', 'Slovakia',
    'Slovenia', 'Spain'];
  const COUNTRY_CURRENCY = {
    'United States': 'USD', 'South Africa': 'ZAR', 'United Kingdom': 'GBP', 'Japan': 'JPY', 'Canada': 'CAD',
    'Switzerland': 'CHF', 'Australia': 'AUD', 'China': 'CNY', 'Hong Kong': 'HKD', 'Taiwan': 'TWD',
    'South Korea': 'KRW', 'India': 'INR', 'Brazil': 'BRL', 'Mexico': 'MXN', 'Saudi Arabia': 'SAR',
    'Singapore': 'SGD', 'Sweden': 'SEK', 'Denmark': 'DKK', 'Norway': 'NOK', 'Israel': 'ILS',
    'Indonesia': 'IDR', 'Malaysia': 'MYR', 'Thailand': 'THB', 'Poland': 'PLN', 'New Zealand': 'NZD',
    'United Arab Emirates': 'AED', 'Turkey': 'TRY', 'Chile': 'CLP', 'Philippines': 'PHP',
    'Peru': 'PEN', 'Colombia': 'COP', 'Argentina': 'ARS', 'Czech Republic': 'CZK', 'Hungary': 'HUF',
    'Egypt': 'EGP', 'Qatar': 'QAR', 'Kuwait': 'KWD', 'Vietnam': 'VND', 'Pakistan': 'PKR', 'Nigeria': 'NGN',
    'Kenya': 'KES', 'Morocco': 'MAD', 'Bangladesh': 'BDT', 'Iceland': 'ISK', 'Romania': 'RON', 'Bulgaria': 'BGN',
    ...Object.fromEntries(EURO.map(c => [c, 'EUR'])),
  };
  const COUNTRY_ALIASES = {
    'us': 'United States', 'usa': 'United States', 'united states of america': 'United States',
    'uk': 'United Kingdom', 'britain': 'United Kingdom', 'great britain': 'United Kingdom',
    'korea': 'South Korea', 'republic of korea': 'South Korea', 'korea (the republic of)': 'South Korea',
    'taiwan (province of china)': 'Taiwan', 'uae': 'United Arab Emirates', 'sa': 'South Africa',
    'czechia': 'Czech Republic', 'türkiye': 'Turkey', 'turkiye': 'Turkey', 'viet nam': 'Vietnam',
  };
  // A fund's leftover "Other" / "Rest of world" slice has no country, so its currency is unknown
  const NO_COUNTRY = new Set(['other', 'others', 'rest of world', 'other countries', 'unknown', 'cash', 'n/a']);

  // Country -> currency, or LIMITED when we can't tell
  function currencyOfCountry(country) {
    const raw = String(country || '').trim();
    if (!raw || NO_COUNTRY.has(raw.toLowerCase())) return LIMITED;
    const name = COUNTRY_ALIASES[raw.toLowerCase()] || raw;
    return COUNTRY_CURRENCY[name] || LIMITED;
  }

  /* Where a holding's value sits by currency, as [currency, share 0..1] pairs.
     Cash: its own currency. Shares: the company's country. Funds: their
     country split. No data: Limited data. A fund can also give currencyWeightings
     directly (e.g. a currency-hedged fund). */
  function underlyingSplit(h) {
    if (h.quoteType === 'CASH') return [[h.currency || LIMITED, 1]];
    const direct = h.currencyWeightings;
    const countries = h.countryWeightings;
    const weights = direct
      ? Object.entries(direct)
      : countries
        ? Object.entries(countries).map(([c, pct]) => [currencyOfCountry(c), pct])
        : null;
    if (weights) {
      const sum = weights.reduce((s, [, v]) => s + (v > 0 ? v : 0), 0);
      if (sum > 0) {
        const out = {};
        for (const [cur, v] of weights) if (v > 0) out[cur] = (out[cur] || 0) + v / sum;
        return Object.entries(out);
      }
    }
    if (h.quoteType === 'EQUITY' && h.country) return [[currencyOfCountry(h.country), 1]];
    return [[LIMITED, 1]];
  }

  /* Both views of currency exposure, plus the flows between them.
     trading:    the currency each holding is bought in
     underlying: the currencies the money really moves with
     flows:      [{ from: trading currency, to: underlying currency, value, pct }]
     coveragePct: share of the portfolio with underlying data (not Limited data) */
  function calcCurrencyExposure(holdings, opts) {
    const rows = included(holdings, opts);
    const total = rows.reduce((s, h) => s + opts.valueOf(h), 0);
    const empty = { trading: [], underlying: [], flows: [], coveragePct: 0, total: 0 };
    if (!(total > 0)) return empty;

    const trading = {}, underlying = {}, flows = {}, parts = [];
    for (const h of rows) {
      const value = opts.valueOf(h);
      if (!(value > 0)) continue;
      const from = h.currency || LIMITED;
      trading[from] = (trading[from] || 0) + value;
      for (const [to, share] of underlyingSplit(h)) {
        parts.push({ ticker: h.ticker, name: h.name || h.ticker, quoteType: h.quoteType, from, to, share, value: value * share });
        underlying[to] = (underlying[to] || 0) + value * share;
        const k = `${from}>${to}`;
        flows[k] = (flows[k] || 0) + value * share;
      }
    }

    // Biggest first; Limited data always last
    const rank = n => (n === LIMITED ? 1 : 0);
    const toGroups = obj => Object.entries(obj)
      .map(([name, value]) => ({ name, value, percentage: round(value / total * 100, 1) }))
      .sort((a, b) => rank(a.name) - rank(b.name) || b.value - a.value);
    return {
      trading: toGroups(trading),
      underlying: toGroups(underlying),
      flows: Object.entries(flows).map(([k, value]) => {
        const [from, to] = k.split('>');
        return { from, to, value, pct: round(value / total * 100, 1) };
      }),
      coveragePct: round((total - (underlying[LIMITED] || 0)) / total * 100, 1),
      total,
      parts, // one entry per holding per underlying currency, for drill-down
    };
  }

  /* The holdings behind part of the flow diagram, biggest first.
     sel: { from } (a bought-in bar), { to } (a really-in bar), or { from, to } (a ribbon).
     Each row: ticker, name, value, pctOfPortfolio, pctOfSelection, and
     shareOfHolding (how much of that holding sits in the selected currency). */
  function currencyContributors(fx, sel) {
    const match = p => (!sel.from || p.from === sel.from) && (!sel.to || p.to === sel.to);
    const byTicker = {};
    for (const p of fx.parts.filter(match)) {
      const row = byTicker[p.ticker] ||= { ticker: p.ticker, name: p.name, quoteType: p.quoteType, value: 0, shareOfHolding: 0 };
      row.value += p.value;
      row.shareOfHolding += p.share;
    }
    const rows = Object.values(byTicker).filter(r => r.value > 0);
    const selTotal = rows.reduce((s, r) => s + r.value, 0);
    return {
      total: selTotal,
      pctOfPortfolio: fx.total ? round(selTotal / fx.total * 100, 1) : 0,
      rows: rows
        .map(r => ({
          ...r,
          pctOfPortfolio: round(r.value / fx.total * 100, 1),
          pctOfSelection: round(r.value / selTotal * 100, 1),
          shareOfHolding: round(Math.min(1, r.shareOfHolding) * 100, 1),
        }))
        .sort((a, b) => b.value - a.value),
    };
  }


  /* ── Data quality ──────────────────────────────────────────────────── */

  /* How complete a holding's look-through data is.
     Full: everything Xray needs. Partial: some of it. Limited: none.
     Cash is always Full. Shares need a sector and a country. Funds need a
     sector split, top holdings and a country split that places at least 95%. */
  function dataQuality(h) {
    if (h.quoteType === 'CASH') return { level: 'Full', missing: [] };
    if (h.quoteType === 'EQUITY') {
      const missing = [!h.sector && 'sector', !h.country && 'country'].filter(Boolean);
      return { level: missing.length === 0 ? 'Full' : missing.length === 2 ? 'Limited' : 'Partial', missing };
    }
    const hasSector = !!(h.sectorWeightings && Object.keys(h.sectorWeightings).length);
    const hasHoldings = !!h.topHoldings?.length;
    const countries = h.countryWeightings ? Object.entries(h.countryWeightings) : [];
    const total = countries.reduce((s, [, v]) => s + (v > 0 ? v : 0), 0);
    const unplaced = countries.filter(([c]) => currencyOfCountry(c) === LIMITED).reduce((s, [, v]) => s + (v > 0 ? v : 0), 0);
    const hasCountries = total > 0;
    const missing = [
      !hasSector && 'sector split',
      !hasHoldings && 'top holdings',
      !hasCountries ? 'country split' : unplaced / total > 0.05 && 'part of the country split',
    ].filter(Boolean);
    if (!missing.length) return { level: 'Full', missing };
    if (!hasSector && !hasHoldings && !hasCountries) return { level: 'Limited', missing };
    return { level: 'Partial', missing };
  }

  // Share of the portfolio (by value) at each data level
  function dataCoverage(holdings, opts) {
    const rows = included(holdings, opts);
    const total = rows.reduce((s, h) => s + opts.valueOf(h), 0);
    const by = { Full: 0, Partial: 0, Limited: 0 };
    for (const h of rows) by[dataQuality(h).level] += opts.valueOf(h);
    const pct = v => (total > 0 ? round(v / total * 100, 0) : 0);
    return { fullPct: pct(by.Full), partialPct: pct(by.Partial), limitedPct: pct(by.Limited) };
  }

  /* ── Overview insights ─────────────────────────────────────────────── */

  /* Up to three plain-language insights for the overview.
     top: calcTopHoldings result; sector: calcSectorExposure().sector;
     fx: calcCurrencyExposure result; names: { currency code -> singular, plural }. */
  function buildInsights({ top, sector, fx, baseCurrency, names = {}, displayTicker = t => t }) {
    const out = [];
    const nm = c => names[c] || { one: c, many: c };
    const listRoutes = r => {
      const parts = r.map(x => (x === 'Direct' ? 'directly' : displayTicker(x)));
      return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
    };
    const t = top?.[0];
    if (t && t.totalPct > 0) {
      const routes = t.routes.length;
      out.push({
        label: routes > 1 ? `Same company, ${routes} routes` : 'Biggest company',
        big: `${t.totalPct.toFixed(1)}%`,
        text: `of your money is in ${t.name || t.symbol}${routes > 1 ? `, through ${listRoutes(t.routes)}` : ''}.`,
      });
    }
    if (fx?.total > 0) {
      const pctOf = (list, c) => (list.find(g => g.name === c) || {}).percentage || 0;
      const bought = pctOf(fx.trading, baseCurrency), real = pctOf(fx.underlying, baseCurrency);
      const n = nm(baseCurrency);
      if (bought - real >= 5) {
        out.push({ label: `Mostly not in ${n.many}`, big: `${Math.round(bought)}% → ${Math.round(real)}%`,
          text: `bought in ${n.many}, but only ${Math.round(real)}% really moves with the ${n.one}.` });
      } else {
        const lead = fx.underlying.find(g => g.name !== LIMITED);
        if (lead) {
          const ln = nm(lead.name);
          out.push({ label: lead.name === baseCurrency ? `Mostly in ${ln.many}` : `Mostly ${ln.many}`,
            big: `${Math.round(lead.percentage)}%`, text: `of your money really moves with the ${ln.one}.` });
        }
      }
    }
    const lead = Object.entries(sector || {}).find(([k]) => k !== LIMITED);
    if (lead) {
      const [name, pct] = lead;
      out.push({ label: pct >= 30 ? `${name}-heavy` : 'Biggest sector', big: `${Math.round(pct)}%`,
        text: `of your invested money is in ${name.toLowerCase()} companies.` });
    }
    return out;
  }

  return { dataQuality, dataCoverage, buildInsights, currencyContributors, calcCurrencyExposure, currencyOfCountry, underlyingSplit, calcSectorExposure, sectorGroups, calcTopHoldings, baseTicker, LIMITED, LIMITED_COLOR, UNKNOWN: LIMITED, UNKNOWN_COLOR: LIMITED_COLOR };
});
