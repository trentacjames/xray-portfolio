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

test('holdings with no sector data become "Unknown" instead of inflating the rest', () => {
  const stxndq = { ticker: 'STXNDQ.JO', quoteType: 'ETF', units: 50, currentPrice: 100, currency: 'ZAR', sectorWeightings: { Technology: 54, Communications: 46 } };
  const stx40 = { ticker: 'STX40.JO', quoteType: 'ETF', units: 50, currentPrice: 100, currency: 'ZAR' }; // no data
  const r = calcSectorExposure([stxndq, stx40], opts());
  assert.equal(r.sector.Technology, 27);          // not 54
  assert.equal(r.sector.Unknown, 50);
  assert.equal(r.coveragePct, 50);
  assert.deepEqual(Object.keys(r.sector).at(-1), 'Unknown');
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
  assert.equal(r.sector.Unknown, undefined);
});

test('all-cash or empty portfolios give no sectors', () => {
  const cash = { ticker: 'CASH-ZAR', quoteType: 'CASH', units: 1000, currentPrice: 1, currency: 'ZAR' };
  assert.deepEqual(calcSectorExposure([cash], opts()).sector, {});
  assert.deepEqual(calcSectorExposure([], opts()).sector, {});
});

test('chart groups fold small sectors into Other and keep Unknown separate and grey', () => {
  const g = sectorGroups({ Technology: 60, Energy: 1, Utilities: 1.5, Unknown: 1 });
  assert.deepEqual(g.map(x => x.name), ['Technology', 'Other', 'Unknown']);
  assert.equal(g[1].percentage, 2.5);
  assert.ok(g[2].color);
});

test('baseTicker strips exchange suffixes only', () => {
  assert.equal(baseTicker('npn.jo'), 'NPN');
  assert.equal(baseTicker('BRK.B'), 'BRK');       // known simplification, documented
  assert.equal(baseTicker('AAPL'), 'AAPL');
});

const { calcCurrencyExposure, currencyMoveImpact, currencyOfCountry } = require('../public/lookthrough');

test('a rand ETF holding US companies is ZAR when bought, mostly USD underneath', () => {
  const stxndq = { ticker: 'STXNDQ.JO', quoteType: 'ETF', units: 36.66, currentPrice: 272.74, currency: 'ZAR',
    countryWeightings: { 'United States': 97.44, Other: 2.56 } };
  const cash = { ticker: 'CASH-ZAR', quoteType: 'CASH', units: 10000, currentPrice: 1, currency: 'ZAR' };
  const r = calcCurrencyExposure([stxndq, cash], opts());
  assert.deepEqual(r.trading.map(g => [g.name, g.percentage]), [['ZAR', 100]]);
  assert.deepEqual(r.underlying.map(g => g.name), ['ZAR', 'USD', 'Other']);
  assert.equal(r.underlying.find(g => g.name === 'USD').percentage, 48.7);
  assert.equal(r.coveragePct, 100);
  // Every rand flows somewhere: flows add up to the whole portfolio
  assert.equal(Math.round(r.flows.reduce((s, f) => s + f.value, 0)), Math.round(r.total));
  assert.ok(r.flows.some(f => f.from === 'ZAR' && f.to === 'USD'));
});

test('shares use their country, funds without data are Unknown and listed last', () => {
  const tsm = { ticker: 'TSM', quoteType: 'EQUITY', units: 1, currentPrice: 100, currency: 'USD', country: 'Taiwan' };
  const nodata = { ticker: 'XYZ', quoteType: 'ETF', units: 1, currentPrice: 100, currency: 'USD' };
  const vt = { ticker: 'VT', quoteType: 'ETF', units: 2, currentPrice: 100, currency: 'USD',
    countryWeightings: { 'United States': 62.21, Japan: 5.81, Taiwan: 3.15, Other: 28.83 } };
  const r = calcCurrencyExposure([tsm, nodata, vt], opts());
  assert.equal(r.underlying.at(-1).name, 'Unknown');
  assert.equal(r.underlying.at(-2).name, 'Other');
  assert.equal(r.coveragePct, 75);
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
  assert.equal(currencyOfCountry('Narnia'), 'Other');
  assert.equal(currencyOfCountry(''), null);
});

test('a weaker rand lifts the foreign part of the portfolio', () => {
  const underlying = [{ name: 'USD', value: 9744 }, { name: 'ZAR', value: 10256 }, { name: 'Unknown', value: 0 }];
  const r = currencyMoveImpact(underlying, 'ZAR', 10);
  assert.equal(r.foreignPct, 48.7);
  assert.equal(r.changePct, 4.87);
  assert.equal(Math.round(r.changeValue), 974);
});

test('biggest currency gap picks the most money bought in one currency but held in another', () => {
  const { biggestCurrencyGap } = require('../public/lookthrough');
  const stxndq = { ticker: 'STXNDQ.JO', name: 'Satrix Nasdaq 100 ETF', quoteType: 'ETF', units: 700, currentPrice: 272.74, currency: 'ZAR',
    countryWeightings: { 'United States': 97.44, Other: 2.56 } };
  const voo = { ticker: 'VOO', quoteType: 'ETF', units: 10, currentPrice: 100, currency: 'USD', countryWeightings: { 'United States': 100 } };
  const cash = { ticker: 'CASH_ZAR', quoteType: 'CASH', units: 1e6, currentPrice: 1, currency: 'ZAR' };
  const g = biggestCurrencyGap([voo, cash, stxndq], opts());
  assert.equal(g.holding.ticker, 'STXNDQ.JO');
  assert.equal(g.from, 'ZAR');
  assert.equal(g.to, 'USD');
  assert.equal(g.toPct, 97);
  assert.equal(biggestCurrencyGap([voo, cash], opts()), null); // no gap: nothing bought in one currency and held in another
});
