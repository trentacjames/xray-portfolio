const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { createExtractRouter } = require('../src/extract/route');
const { _resetForTests } = require('../src/extract/access');
const { fakeStatement, blankPdf, fakePng, fakeJpeg, fakeExe, asFile } = require('./fixtures');

// Stands in for Claude: checks it got the table text, returns fixed rows
async function fakeExtract(text) {
  assert.match(text, /Satrix 40 Portfolio/);
  return {
    statement: { platform: 'Example Broker', statement_date: '2026-11-14', account_currency: 'ZAR', total_value: 46429.55 },
    rows: [
      { name: 'Satrix 40 Portfolio', ticker: 'STX40', ticker_source: 'guessed', asset_type: 'ETF', units: 120.5, price: 95.1, market_value: 11459.55, currency: 'ZAR', confidence: 0.95 },
      { name: 'Satrix MSCI World Feeder', ticker: 'STXWDM', ticker_source: 'guessed', asset_type: 'ETF', units: 300, price: 112.4, market_value: 33720, currency: 'ZAR', confidence: 0.9 },
      { name: 'Cash', ticker: null, ticker_source: 'none', asset_type: 'CASH', units: 1250, market_value: 1250, currency: 'ZAR', confidence: 1 },
    ],
    model: 'fake', usage: { input_tokens: 1500, output_tokens: 400 }, estCostUsd: 0.00035,
  };
}
const QUOTES = { 'STX40.JO': { price: 96, currency: 'ZAR' }, 'STXWDM.JO': { price: 113, currency: 'ZAR' } };

async function withServer(fn) {
  const app = express();
  app.use('/api/extract', createExtractRouter({
    extract: fakeExtract,
    quoteMany: async s => Object.fromEntries(s.filter(x => QUOTES[x]).map(x => [x, QUOTES[x]])),
    search: async () => [],
    today: () => new Date('2026-11-18'),
  }));
  const server = app.listen(0);
  try { await fn(`http://127.0.0.1:${server.address().port}/api/extract`); }
  finally { server.close(); }
}

test('end to end with a made-up statement', async () => {
  process.env.XRAY_UPLOAD_CODE = 'letmein';
  _resetForTests();
  await withServer(async url => {
    const pdf = await fakeStatement();
    const denied = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-access-code': 'wrong' }, body: pdf });
    assert.equal(denied.status, 401);

    const verify = await fetch(`${url}/verify`, { method: 'POST', headers: { 'x-access-code': 'letmein' } });
    assert.equal(verify.status, 200);

    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-access-code': 'letmein' }, body: pdf });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.rows.map(r => r.match?.symbol), ['STX40.JO', 'STXWDM.JO', 'CASH_ZAR']);
    assert.deepEqual(body.rows.map(r => r.status), ['warn', 'warn', 'ok']); // guessed tickers get a warning
    assert.deepEqual(body.warnings, []);
    assert.equal(body.statement.platform, 'Example Broker');
  });
});

test('rejects non-PDF and oversized bodies', async () => {
  process.env.XRAY_UPLOAD_CODE = 'letmein';
  _resetForTests();
  await withServer(async url => {
    const h = { 'content-type': 'application/pdf', 'x-access-code': 'letmein' };
    assert.equal((await fetch(url, { method: 'POST', headers: h, body: 'not a pdf' })).status, 415);
    assert.equal((await fetch(url, { method: 'POST', headers: h, body: Buffer.alloc(4 * 1024 * 1024) })).status, 413);
  });
});

// Stands in for Claude on screenshots and scans: records what it was sent
function blockExtract(seen) {
  return async input => {
    seen.push(input);
    return {
      statement: { platform: 'EasyEquities', account_currency: 'ZAR' },
      rows: [
        { name: 'Satrix 40 Portfolio', ticker: 'STX40', ticker_source: 'guessed', asset_type: 'ETF', units: null, price: null, market_value: 960, currency: 'ZAR', confidence: 0.9 },
        { name: 'Satrix MSCI World Feeder', ticker: 'STXWDM', ticker_source: 'guessed', asset_type: 'ETF', units: 0.0452, price: 113, market_value: 5.11, currency: 'ZAR', confidence: 0.9 },
      ],
      model: 'fake', usage: { input_tokens: 5000, output_tokens: 300 }, estCostUsd: 0.01,
    };
  };
}

async function withBlockServer(seen, fn) {
  const app = express();
  app.use('/api/extract', createExtractRouter({
    extract: blockExtract(seen),
    quoteMany: async s => Object.fromEntries(s.filter(x => QUOTES[x]).map(x => [x, QUOTES[x]])),
    search: async () => [],
    today: () => new Date('2026-11-18'),
  }));
  const server = app.listen(0);
  try { await fn(`http://127.0.0.1:${server.address().port}/api/extract`); }
  finally { server.close(); }
}

const postJson = (url, files, code = 'letmein') => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-access-code': code }, body: JSON.stringify({ files }),
});

test('screenshots: sent to the AI as images in order, units worked out, rows marked for checking', async () => {
  process.env.XRAY_UPLOAD_CODE = 'letmein';
  _resetForTests();
  const seen = [];
  await withBlockServer(seen, async url => {
    const res = await postJson(url, [asFile(fakePng()), asFile(fakeJpeg())]);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(seen[0].kind, 'images');
    assert.deepEqual(seen[0].blocks.filter(b => b.type === 'image').map(b => b.source.media_type), ['image/png', 'image/jpeg']);
    assert.equal(body.inputKind, 'images');
    assert.equal(body.pageCount, 2);
    assert.equal(body.rows[0].units, 10);            // 960 / today's 96
    assert.equal(body.rows[0].unitsSource, 'live_price');
    assert.equal(body.rows[1].units, 0.0452);        // fractional, as printed
    assert.ok(body.rows.every(r => r.status === 'warn' && r.source === 'image'));
  });
});

test('scanned PDFs go to the AI as a PDF instead of failing', async () => {
  process.env.XRAY_UPLOAD_CODE = 'letmein';
  _resetForTests();
  const seen = [];
  await withBlockServer(seen, async url => {
    const scan = await blankPdf();
    for (const res of [
      await postJson(url, [asFile(scan)]),
      await fetch(url, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-access-code': 'letmein' }, body: scan }),
    ]) {
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.inputKind, 'scan');
    }
    assert.equal(seen.length, 2);
    assert.ok(seen.every(s => s.kind === 'scan' && s.blocks.some(b => b.type === 'document')));
  });
});

test('rejects bad screenshot uploads before calling the AI', async () => {
  process.env.XRAY_UPLOAD_CODE = 'letmein';
  _resetForTests();
  const seen = [];
  await withBlockServer(seen, async url => {
    assert.equal((await postJson(url, [asFile(fakePng())], 'wrong')).status, 401);
    assert.equal((await postJson(url, Array(6).fill(asFile(fakePng())))).status, 413);
    assert.equal((await postJson(url, [asFile(fakeExe())])).status, 415);
    assert.equal((await postJson(url, [asFile(fakePng()), asFile(await fakeStatement())])).status, 400);
    assert.equal((await postJson(url, [])).status, 400);
    const big = { data: Buffer.alloc(3.5 * 1024 * 1024).toString('base64') };
    assert.equal((await postJson(url, [big])).status, 413);
    const broken = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-access-code': 'letmein' }, body: '{nope' });
    assert.equal(broken.status, 400);
  });
  assert.equal(seen.length, 0);
});
