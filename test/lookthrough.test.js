const test = require('node:test');
const assert = require('node:assert');
const { calcSectorExposure, sectorGroups, calcTopHoldings, baseTicker } = require('../public/lookthrough');

// Values in the base currency are just units x price in these tests
const opts = (excluded = []) => ({ excluded: new Set(excluded), valueOf: h => h.units * h.currentPrice });
const vt = { ticker: 'VT', quoteType: 'ETF', units: 10, currentPrice: 100, currency: 'USD',
  sectorWeightings: { Technology: 25, Financials: 15, Other: 60 },
  topHoldings: [{ symbol: 'AAPL', name: 'Apple Inc', pct: 4 }, { symbol: 'MSFT', name: 'Microsoft', pct: 3.5 }] };

test('a share owned directly shows in top holdings even if no ETF holds it', () => {
  const abc = { ticker: 'ABC', name: 'ABC Corp', quoteType: 'EQUITY', units: 200, currentPrice: 100, currency: 'USD', sector: 'Industrials' };
  const top = calcTopHoldings([abc, vt], opts());
  assert.equal(top[0].symbol, 'ABC');
  assert.equal(top[0].totalPct, 95.24);           // 20,000 of 21,000
  assert.deepEqual(top[0].routes, ['Direct']);
  assert.equal(top.find(t => t.symbol === 'AAPL').totalPct, 0.19); // 4.76% x 4%
});

test('direct and ETF exposure to the same JSE company merge (NPN.JO = NPN)', () => {
  const npn = { ticker: 'NPN.JO', name: 'Naspers', quoteType: 'EQUITY', units: 1, currentPrice: 500, currency: 'ZAR' };
  const stx40 = { ticker: 'STX40.JO', quoteType: 'ETF', units: 5, currentPrice: 100, currency: 'ZAR',
    topHoldings: [{ symbol: 'NPN', name: 'Naspers Ltd', pct: 20 }] };
  const top = calcTopHoldings([npn, stx40], opts());
  assert.equal(top.length, 1);
  assert.equal(top[0].symbol, 'NPN.JO');          // the ticker the user holds
  assert.deepEqual(top[0].routes.sort(), ['Direct', 'STX40.JO']);
  assert.equal(top[0].directPct, 50);
  assert.equal(top[0].indirectPct, 10);
  assert.equal(top[0].totalPct, 60);
});

test('top holdings respect exclusions and the limit', () => {
  const shares = Array.from({ length: 20 }, (_, i) => ({ ticker: `S${i}`, quoteType: 'EQUITY', units: 1, currentPrice: i + 1, currency: 'USD' }));
  assert.equal(calcTopHoldings(shares, opts()).length, 15);
  assert.ok(!calcTopHoldings(shares, opts(['S19'])).some(t => t.symbol === 'S19'));
  assert.deepEqual(calcTopHoldings([], opts()), []);
});

test('holdings with no sector data become "Limited data" instead of inflating the rest', () => {
  const stxndq = { ticker: 'STXNDQ.JO', quoteType: 'ETF', units: 50, currentPrice: 100, currency: 'ZAR', sectorWeightings: { Technology: 54, Communications: 46 } };
  const stx40 = { ticker: 'STX40.JO', quoteType: 'ETF', units: 50, currentPrice: 100, currency: 'ZAR' }; // no data
  const r = calcSectorExposure([stxndq, stx40], opts());
  assert.equal(r.sector.Technology, 27);          // not 54
  assert.equal(r.sector['Limited data'], 50);
  assert.equal(r.coveragePct, 50);
  assert.deepEqual(Object.keys(r.sector).at(-1), 'Limited data');
});

test('cash is left out of sectors but reported; split is scaled per holding', () => {
  const cash = { ticker: 'CASH-ZAR', quoteType: 'CASH', units: 1000, currentPrice: 1, currency: 'ZAR' };
  const fund = { ticker: 'F', quoteType: 'ETF', units: 30, currentPrice: 100, currency: 'ZAR', sectorWeightings: { Technology: 45, Energy: 45 } }; // sums to 90
  const share = { ticker: 'S', quoteType: 'EQUITY', units: 10, currentPrice: 100, currency: 'ZAR', sector: 'Energy' };
  const r = calcSectorExposure([cash, fund, share], opts());
  assert.equal(r.cashPct, 20);
  assert.equal(r.coveragePct, 100);
  assert.equal(r.sector.Technology, 37.5);        // 1,500 of 4,000 invested
  assert.equal(r.sector.Energy, 62.5);
  assert.equal(r.sector['Limited data'], undefined);
});

test('all-cash or empty portfolios give no sectors', () => {
  const cash = { ticker: 'CASH-ZAR', quoteType: 'CASH', units: 1000, currentPrice: 1, currency: 'ZAR' };
  assert.deepEqual(calcSectorExposure([cash], opts()).sector, {});
  assert.deepEqual(calcSectorExposure([], opts()).sector, {});
});

test('chart groups fold small sectors into Other and keep Limited data separate and grey', () => {
  const g = sectorGroups({ Technology: 60, Energy: 1, Utilities: 1.5, 'Limited data': 1 });
  assert.deepEqual(g.map(x => x.name), ['Technology', 'Other', 'Limited data']);
  assert.equal(g[1].percentage, 2.5);
  assert.ok(g[2].color);
});

test('baseTicker strips exchange suffixes only', () => {
  assert.equal(baseTicker('npn.jo'), 'NPN');
  assert.equal(baseTicker('BRK.B'), 'BRK');       // known simplification, documented
  assert.equal(baseTicker('AAPL'), 'AAPL');
});

const { calcCurrencyExposure, currencyOfCountry } = require('../public/lookthrough');

test('a rand ETF holding US companies is ZAR when bought, mostly USD underneath', () => {
  const stxndq = { ticker: 'STXNDQ.JO', quoteType: 'ETF', units: 36.66, currentPrice: 272.74, currency: 'ZAR',
    countryWeightings: { 'United States': 97.44, Other: 2.56 } };
  const cash = { ticker: 'CASH-ZAR', quoteType: 'CASH', units: 10000, currentPrice: 1, currency: 'ZAR' };
  const r = calcCurrencyExposure([stxndq, cash], opts());
  assert.deepEqual(r.trading.map(g => [g.name, g.percentage]), [['ZAR', 100]]);
  assert.deepEqual(r.underlying.map(g => g.name), ['ZAR', 'USD', 'Limited data']); // the fund's leftover 'Other' slice
  assert.equal(r.underlying.find(g => g.name === 'USD').percentage, 48.7);
  assert.equal(r.coveragePct, 98.7);
  // Every rand flows somewhere: flows add up to the whole portfolio
  assert.equal(Math.round(r.flows.reduce((s, f) => s + f.value, 0)), Math.round(r.total));
  assert.ok(r.flows.some(f => f.from === 'ZAR' && f.to === 'USD'));
});

test('shares use their country, funds without data are Limited data and listed last', () => {
  const tsm = { ticker: 'TSM', quoteType: 'EQUITY', units: 1, currentPrice: 100, currency: 'USD', country: 'Taiwan' };
  const nodata = { ticker: 'XYZ', quoteType: 'ETF', units: 1, currentPrice: 100, currency: 'USD' };
  const vt = { ticker: 'VT', quoteType: 'ETF', units: 2, currentPrice: 100, currency: 'USD',
    countryWeightings: { 'United States': 62.21, Japan: 5.81, Taiwan: 3.15, Other: 28.83 } };
  const r = calcCurrencyExposure([tsm, nodata, vt], opts());
  assert.equal(r.underlying.at(-1).name, 'Limited data');
  assert.ok(!r.underlying.some(g => g.name === 'Other' || g.name === 'Unknown'));
  assert.equal(r.coveragePct, 60.6);  // no-data fund (25%) + VT's 28.83% 'Other' slice (14.4%)
  assert.equal(r.underlying.find(g => g.name === 'TWD').percentage, 26.6); // 100 + 3.15% of 200, of 400
});

test('currencyWeightings override countries (e.g. a hedged fund)', () => {
  const hedged = { ticker: 'H', quoteType: 'ETF', units: 1, currentPrice: 100, currency: 'ZAR',
    countryWeightings: { 'United States': 100 }, currencyWeightings: { ZAR: 100 } };
  assert.deepEqual(calcCurrencyExposure([hedged], opts()).underlying.map(g => g.name), ['ZAR']);
});

test('country names map to currencies, with common aliases', () => {
  assert.equal(currencyOfCountry('United States'), 'USD');
  assert.equal(currencyOfCountry('USA'), 'USD');
  assert.equal(currencyOfCountry('Republic of Korea'), 'KRW');
  assert.equal(currencyOfCountry('Netherlands'), 'EUR');
  assert.equal(currencyOfCountry('Narnia'), 'Limited data');
  assert.equal(currencyOfCountry('Other'), 'Limited data');
  assert.equal(currencyOfCountry('Peru'), 'PEN');
  assert.equal(currencyOfCountry(''), 'Limited data');
});


test('currency drill-down lists the holdings behind a bar or a ribbon', () => {
  const { currencyContributors } = require('../public/lookthrough');
  const stxndq = { ticker: 'STXNDQ.JO', name: 'Satrix Nasdaq 100 ETF', quoteType: 'ETF', units: 100, currentPrice: 100, currency: 'ZAR',
    countryWeightings: { 'United States': 97.44, Other: 2.56 } };
  const stx500 = { ticker: 'STX500.JO', name: 'Satrix S&P 500 ETF', quoteType: 'ETF', units: 50, currentPrice: 100, currency: 'ZAR',
    countryWeightings: { 'United States': 100 } };
  const aapl = { ticker: 'AAPL', name: 'Apple', quoteType: 'EQUITY', units: 10, currentPrice: 100, currency: 'USD', country: 'United States' };
  const cash = { ticker: 'CASH_ZAR', name: 'Cash', quoteType: 'CASH', units: 4000, currentPrice: 1, currency: 'ZAR' };
  const fx = calcCurrencyExposure([stxndq, stx500, aapl, cash], opts());

  // Ribbon: bought in rand, really in dollars
  const ribbon = currencyContributors(fx, { from: 'ZAR', to: 'USD' });
  assert.deepEqual(ribbon.rows.map(r => r.ticker), ['STXNDQ.JO', 'STX500.JO']);
  assert.equal(ribbon.rows[0].shareOfHolding, 97.4);
  assert.equal(ribbon.rows[1].shareOfHolding, 100);
  assert.equal(ribbon.pctOfPortfolio, 73.7);         // (9,744 + 5,000) of 20,000

  // Right bar: everything really in dollars, including Apple bought in USD
  const usd = currencyContributors(fx, { to: 'USD' });
  assert.deepEqual(usd.rows.map(r => r.ticker), ['STXNDQ.JO', 'STX500.JO', 'AAPL']);

  // Left bar: everything bought in rand
  assert.deepEqual(currencyContributors(fx, { from: 'ZAR' }).rows.map(r => r.ticker), ['STXNDQ.JO', 'STX500.JO', 'CASH_ZAR']);

  // Limited data: only the part of STXNDQ without a country
  const limited = currencyContributors(fx, { to: 'Limited data' });
  assert.deepEqual(limited.rows.map(r => [r.ticker, r.shareOfHolding]), [['STXNDQ.JO', 2.6]]);
});

const { dataQuality, dataCoverage, buildInsights } = require('../public/lookthrough');

test('data quality: Full, Partial or Limited per holding, with what is missing', () => {
  assert.equal(dataQuality({ quoteType: 'CASH' }).level, 'Full');
  assert.equal(dataQuality({ quoteType: 'EQUITY', sector: 'Tech', country: 'United States' }).level, 'Full');
  assert.deepEqual(dataQuality({ quoteType: 'EQUITY', sector: 'Tech' }), { level: 'Partial', missing: ['country'] });
  assert.equal(dataQuality({ quoteType: 'EQUITY' }).level, 'Limited');
  const full = { quoteType: 'ETF', sectorWeightings: { Tech: 100 }, topHoldings: [{ symbol: 'A', pct: 5 }], countryWeightings: { 'United States': 97.44, Other: 2.56 } };
  assert.equal(dataQuality(full).level, 'Full');                     // 2.6% unplaced is within 5%
  const vt = { ...full, countryWeightings: { 'United States': 87.5, Other: 12.5 } };
  assert.deepEqual(dataQuality(vt), { level: 'Partial', missing: ['part of the country split'] });
  const yahooOnly = { quoteType: 'ETF', sectorWeightings: { Tech: 100 }, topHoldings: [{ symbol: 'A', pct: 5 }] };
  assert.deepEqual(dataQuality(yahooOnly), { level: 'Partial', missing: ['country split'] });
  assert.equal(dataQuality({ quoteType: 'ETF' }).level, 'Limited');
});

test('data coverage is the share of money at each level', () => {
  const h = [
    { ticker: 'C', quoteType: 'CASH', units: 50, currentPrice: 1, currency: 'ZAR' },
    { ticker: 'E', quoteType: 'ETF', units: 30, currentPrice: 1, currency: 'ZAR', sectorWeightings: { Tech: 100 } },
    { ticker: 'X', quoteType: 'ETF', units: 20, currentPrice: 1, currency: 'ZAR' },
  ];
  assert.deepEqual(dataCoverage(h, opts()), { fullPct: 50, partialPct: 30, limitedPct: 20 });
  assert.deepEqual(dataCoverage(h, opts(['X'])), { fullPct: 63, partialPct: 38, limitedPct: 0 }); // exclusions respected
});

test('insights read like the design: top company routes, currency gap, top sector', () => {
  const names = { ZAR: { one: 'rand', many: 'rand' }, USD: { one: 'US dollar', many: 'US dollars' } };
  const ins = buildInsights({
    top: [{ symbol: 'AAPL', name: 'Apple', totalPct: 8.1, routes: ['VT', 'VOO', 'STXNDQ.JO', 'Direct'] }],
    sector: { Technology: 42.4, Industrials: 11.3, 'Limited data': 1 },
    fx: { total: 100, trading: [{ name: 'ZAR', percentage: 56.6 }], underlying: [{ name: 'USD', percentage: 69 }, { name: 'ZAR', percentage: 7.1 }] },
    baseCurrency: 'ZAR', names, displayTicker: t => t.replace(/\.JO$/, ''),
  });
  assert.deepEqual(ins.map(i => i.label), ['Same company, 4 routes', 'Mostly not in rand', 'Technology-heavy']);
  assert.equal(ins[0].text, 'of your money is in Apple, through VT, VOO, STXNDQ and directly.');
  assert.equal(ins[1].big, '57% → 7%');
  assert.equal(ins[2].text, 'of your invested money is in technology companies.');
  // A home-currency portfolio gets a plain "mostly in" line instead of a gap
  const home = buildInsights({ fx: { total: 1, trading: [{ name: 'USD', percentage: 100 }], underlying: [{ name: 'USD', percentage: 96 }] }, baseCurrency: 'USD', names });
  assert.deepEqual(home.map(i => [i.label, i.big]), [['Mostly in US dollars', '96%']]);
  assert.deepEqual(buildInsights({}), []);
});
