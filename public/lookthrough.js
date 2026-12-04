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
  const UNKNOWN = 'Unknown';
  const UNKNOWN_COLOR = '#484f58';

  // "NPN.JO" and "NPN" are the same company: ETF holdings lists often drop the exchange suffix
  const baseTicker = t => String(t || '').trim().toUpperCase().replace(/\.[A-Z]{1,4}$/, '');

  const round = (v, dp) => parseFloat(v.toFixed(dp));

  function included(holdings, opts) {
    const excluded = opts.excluded || new Set();
    return holdings.filter(h => !excluded.has(h.ticker));
  }

  /* Sector exposure as % of invested assets (everything except cash).
     Holdings with no sector data go into an "Unknown" slice instead of being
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
    if (unknown > 0) sector[UNKNOWN] = unknown;

    const pct = Object.entries(sector)
      .map(([k, v]) => [k, round(v / invested * 100, 1)])
      .sort((a, b) => (a[0] === UNKNOWN) - (b[0] === UNKNOWN) || b[1] - a[1]);
    return {
      sector: Object.fromEntries(pct),
      coveragePct: round((invested - unknown) / invested * 100, 1),
      cashPct: round(cash / total * 100, 1),
    };
  }

  /* Chart groups: small sectors fold into "Other"; "Unknown" is always its own
     grey slice, last. */
  function sectorGroups(sector, threshold = 2) {
    let other = 0;
    const groups = [];
    for (const [name, pct] of Object.entries(sector)) {
      if (name === UNKNOWN) continue;
      if (pct >= threshold) groups.push({ name, percentage: pct });
      else other += pct;
    }
    if (other > 0) groups.push({ name: 'Other', percentage: round(other, 1) });
    if (sector[UNKNOWN] > 0) groups.push({ name: UNKNOWN, percentage: sector[UNKNOWN], color: UNKNOWN_COLOR });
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
    ...Object.fromEntries(EURO.map(c => [c, 'EUR'])),
  };
  const COUNTRY_ALIASES = {
    'us': 'United States', 'usa': 'United States', 'united states of america': 'United States',
    'uk': 'United Kingdom', 'britain': 'United Kingdom', 'great britain': 'United Kingdom',
    'korea': 'South Korea', 'republic of korea': 'South Korea', 'korea (the republic of)': 'South Korea',
    'taiwan (province of china)': 'Taiwan', 'uae': 'United Arab Emirates', 'sa': 'South Africa',
  };
  const OTHER = 'Other';

  function currencyOfCountry(country) {
    const raw = String(country || '').trim();
    if (!raw) return null;
    const name = COUNTRY_ALIASES[raw.toLowerCase()] || raw;
    return COUNTRY_CURRENCY[name] || OTHER;
  }

  /* Where a holding's value sits by currency, as [currency, share 0..1] pairs.
     Cash: its own currency. Shares: the company's country. Funds: their
     country split. No data: Unknown. A fund can also give currencyWeightings
     directly (e.g. a currency-hedged fund). */
  function underlyingSplit(h) {
    if (h.quoteType === 'CASH') return [[h.currency || UNKNOWN, 1]];
    const direct = h.currencyWeightings;
    const countries = h.countryWeightings;
    const weights = direct
      ? Object.entries(direct)
      : countries
        ? Object.entries(countries).map(([c, pct]) => [currencyOfCountry(c) || OTHER, pct])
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
    return [[UNKNOWN, 1]];
  }

  /* Both views of currency exposure, plus the flows between them.
     trading:    the currency each holding is bought in
     underlying: the currencies the money really moves with
     flows:      [{ from: trading currency, to: underlying currency, value, pct }]
     coveragePct: share of the portfolio with underlying data (not Unknown) */
  function calcCurrencyExposure(holdings, opts) {
    const rows = included(holdings, opts);
    const total = rows.reduce((s, h) => s + opts.valueOf(h), 0);
    const empty = { trading: [], underlying: [], flows: [], coveragePct: 0, total: 0 };
    if (!(total > 0)) return empty;

    const trading = {}, underlying = {}, flows = {};
    for (const h of rows) {
      const value = opts.valueOf(h);
      if (!(value > 0)) continue;
      const from = h.currency || UNKNOWN;
      trading[from] = (trading[from] || 0) + value;
      for (const [to, share] of underlyingSplit(h)) {
        underlying[to] = (underlying[to] || 0) + value * share;
        const k = `${from}>${to}`;
        flows[k] = (flows[k] || 0) + value * share;
      }
    }

    // Biggest first; Other and Unknown always last
    const rank = n => (n === UNKNOWN ? 2 : n === OTHER ? 1 : 0);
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
      coveragePct: round((total - (underlying[UNKNOWN] || 0)) / total * 100, 1),
      total,
    };
  }

  /* Rough change in portfolio value (in the base currency) if the base
     currency moves by movePct against every other currency, share prices
     unchanged. Positive movePct = base currency weakens. Unknown is ignored. */
  function currencyMoveImpact(underlying, baseCurrency, movePct) {
    const known = underlying.filter(g => g.name !== UNKNOWN);
    const total = underlying.reduce((s, g) => s + g.value, 0);
    const foreign = known.filter(g => g.name !== baseCurrency).reduce((s, g) => s + g.value, 0);
    if (!(total > 0)) return { foreignPct: 0, changePct: 0, changeValue: 0 };
    const changeValue = foreign * movePct / 100;
    return { foreignPct: round(foreign / total * 100, 1), changePct: round(changeValue / total * 100, 2), changeValue };
  }

  /* The holding that best shows the gap: the most money bought in one currency
     but sitting in another. Returns { holding, value, from, to, toPct } or null. */
  function biggestCurrencyGap(holdings, opts) {
    let best = null;
    for (const h of included(holdings, opts)) {
      if (h.quoteType === 'CASH') continue;
      const value = opts.valueOf(h);
      const split = underlyingSplit(h).filter(([c]) => c !== UNKNOWN && c !== OTHER && c !== h.currency);
      if (!split.length) continue;
      const [to, share] = split.sort((a, b) => b[1] - a[1])[0];
      const gap = value * share;
      if (!best || gap > best.gap) best = { holding: h, value, from: h.currency, to, toPct: round(share * 100, 0), gap };
    }
    return best;
  }

  return { biggestCurrencyGap, calcCurrencyExposure, currencyMoveImpact, currencyOfCountry, underlyingSplit, calcSectorExposure, sectorGroups, calcTopHoldings, baseTicker, UNKNOWN, UNKNOWN_COLOR };
});
