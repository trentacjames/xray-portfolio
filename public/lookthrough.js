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

  return { calcSectorExposure, sectorGroups, calcTopHoldings, baseTicker, UNKNOWN, UNKNOWN_COLOR };
});
