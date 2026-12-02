const test = require('node:test');
const assert = require('node:assert');
const { validateExtraction, checkLivePrice } = require('../src/extract/checks');

const row = o => ({ name: 'Satrix 40', ticker: 'STX40', ticker_source: 'printed', asset_type: 'ETF',
  units: 100, price: 95, market_value: 9500, currency: 'ZAR', confidence: 0.95, ...o });

test('clean row passes with no warnings', () => {
  const { rows, warnings } = validateExtraction({}, [row()]);
  assert.deepEqual(rows[0].errors, []);
  assert.deepEqual(rows[0].warnings, []);
  assert.deepEqual(warnings, []);
});

test('converts cents to rand', () => {
  const { rows } = validateExtraction({}, [row({ currency: 'ZAc', price: 9500, market_value: 950000 })]);
  assert.equal(rows[0].currency, 'ZAR');
  assert.equal(rows[0].price, 95);
  assert.equal(rows[0].marketValue, 9500);
});

test('flags bad units, unsupported currency and low confidence', () => {
  const { rows } = validateExtraction({}, [
    row({ units: 0 }), row({ name: 'X', ticker: 'X', currency: 'BTC' }), row({ name: 'Y', ticker: 'Y', confidence: 0.4 }),
  ]);
  assert.match(rows[0].errors.join(), /Units/);
  assert.match(rows[1].errors.join(), /not supported/);
  assert.match(rows[2].warnings.join(), /not sure/);
});

test("flags when the statement's own numbers disagree", () => {
  const { rows } = validateExtraction({}, [row({ units: 10 })]);
  assert.match(rows[0].warnings.join(), /does not match the value/);
});

test('flags duplicates', () => {
  const { rows } = validateExtraction({}, [row(), row({ units: 50, market_value: 4750 })]);
  assert.match(rows[1].warnings.join(), /duplicate/);
});

test('rows must add up to the statement total', () => {
  const ok = validateExtraction({ total_value: 9600 }, [row()]);
  assert.deepEqual(ok.warnings, []);
  const bad = validateExtraction({ total_value: 20000 }, [row()]);
  assert.match(bad.warnings.join(), /add up to/);
});

test('old statements are flagged', () => {
  const { warnings } = validateExtraction({ statement_date: '2026-08-01' }, [row()], { today: new Date('2026-11-18') });
  assert.match(warnings.join(), /days old/);
});

test('cash value defaults to the amount', () => {
  const { rows } = validateExtraction({}, [{ name: 'Cash', asset_type: 'CASH', units: 1250, market_value: null, currency: 'ZAR', confidence: 1, ticker_source: 'none' }]);
  assert.equal(rows[0].marketValue, 1250);
  assert.deepEqual(rows[0].errors, []);
});

test('live price check catches cents vs rand and big gaps', () => {
  const base = { assetType: 'ETF', units: 100, marketValue: 9500, currency: 'ZAR', warnings: [] };
  assert.match(checkLivePrice({ ...base, warnings: [], match: { price: 9500, currency: 'ZAR' } }).warnings.join(), /100x/);
  assert.match(checkLivePrice({ ...base, warnings: [], match: { price: 130, currency: 'ZAR' } }).warnings.join(), /today's price/);
  assert.deepEqual(checkLivePrice({ ...base, warnings: [], match: { price: 97, currency: 'ZAR' } }).warnings, []);
  assert.match(checkLivePrice({ ...base, warnings: [], match: { price: 5, currency: 'USD' } }).warnings.join(), /trades in USD/);
});

test('value-only rows get units from the printed price, to 6 decimals', () => {
  const { rows } = validateExtraction({}, [row({ units: null, price: 27331, market_value: 1234.56 })]);
  assert.deepEqual(rows[0].errors, []);
  assert.equal(rows[0].units, 0.045171);
  assert.equal(rows[0].unitsSource, 'statement_price');
});

test('value-only rows with no price wait for the live price', () => {
  const { rows } = validateExtraction({}, [row({ units: null, price: null, market_value: 500 })]);
  assert.deepEqual(rows[0].errors, []);
  assert.equal(rows[0].units, null);
  assert.equal(rows[0].needsUnits, true);
});

test('fractional printed units are kept as they are', () => {
  const { rows } = validateExtraction({}, [row({ units: 0.0452, price: 27331, market_value: 1235.36 })]);
  assert.equal(rows[0].units, 0.0452);
  assert.equal(rows[0].unitsSource, 'printed');
  assert.deepEqual(rows[0].warnings, []);
});

test('rows with neither units nor value are errors; cash with only a value is fine', () => {
  const { rows } = validateExtraction({}, [
    row({ units: null, market_value: null }),
    { name: 'Cash', asset_type: 'CASH', units: null, market_value: 300, currency: 'ZAR', confidence: 1, ticker_source: 'none' },
  ]);
  assert.match(rows[0].errors.join(), /both missing/);
  assert.deepEqual(rows[1].errors, []);
  assert.equal(rows[1].units, 300);
});

test('rows read from images are always marked for checking', () => {
  const { rowStatus } = require('../src/extract/checks');
  const { rows } = validateExtraction({}, [row()], { fromImage: true });
  rows[0].match = { symbol: 'STX40.JO', price: 95, currency: 'ZAR' };
  assert.equal(rows[0].source, 'image');
  assert.equal(rowStatus(rows[0]), 'warn');
});
