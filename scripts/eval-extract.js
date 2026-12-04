#!/usr/bin/env node
// Compares how well screenshots (or a scan) read against a text-PDF statement
// of the same account. Run locally only, on statements in a gitignored folder:
//
//   ANTHROPIC_API_KEY=... node scripts/eval-extract.js private-statements/ee.pdf private-statements/ee-1.png private-statements/ee-2.png
//   ... --scan private-statements/ee.pdf      also read the baseline PDF as if it were a scan
//   ... --model claude-haiku-5-5              try another model for the images
//
// The first file is the baseline and must be a text PDF. Prints a table to the
// terminal only: nothing is written to disk.

const fs = require('fs');
const path = require('path');
const { extractPdfText } = require('../src/extract/pdf-text');
const { extractHoldings } = require('../src/extract/claude');
const { parseFiles, imageBlocks, pdfBlocks } = require('../src/extract/input');
const { validateExtraction } = require('../src/extract/checks');

function usage(msg) {
  if (msg) console.error(msg + '\n');
  console.error('Usage: node scripts/eval-extract.js <baseline.pdf> <screenshot> [screenshot...] [--scan] [--model <id>]');
  process.exit(1);
}

const args = process.argv.slice(2);
const opt = { scan: false, model: undefined };
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--scan') opt.scan = true;
  else if (args[i] === '--model') opt.model = args[++i];
  else files.push(args[i]);
}
if (!files.length) usage();
if (!process.env.ANTHROPIC_API_KEY && !process.env.anthropic_api_key) usage('Set ANTHROPIC_API_KEY first.');
if (files.length < 2 && !opt.scan) usage('Give at least one screenshot to compare, or --scan.');

const key = r => r.ticker || r.name.toLowerCase();
const pct = (a, b) => (a && b ? `${(((b - a) / a) * 100).toFixed(2)}%` : '–');

async function run(label, input) {
  const started = Date.now();
  const ai = await extractHoldings(input, opt.model && typeof input !== 'string' ? { model: opt.model } : {});
  const { rows } = validateExtraction(ai.statement, ai.rows, { fromImage: typeof input !== 'string' });
  const cost = typeof ai.estCostUsd === 'number' ? `$${ai.estCostUsd.toFixed(4)}` : '?';
  console.log(`${label}: ${rows.length} rows · ${ai.model} · ${ai.usage?.input_tokens ?? '?'} tokens in · ${cost} · ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return rows;
}

function compare(label, base, other) {
  const byKey = new Map(other.map(r => [key(r), r]));
  let unitsOk = 0, found = 0;
  console.log(`\n${label} vs baseline`);
  console.log('Holding'.padEnd(34), 'Base units'.padStart(14), 'Read units'.padStart(14), 'Diff'.padStart(9), '  How');
  for (const b of base) {
    const o = byKey.get(key(b));
    if (o) { found++; byKey.delete(key(b)); }
    const diff = o && b.units && o.units ? Math.abs(o.units - b.units) / b.units : null;
    if (diff !== null && diff <= 0.01) unitsOk++;
    console.log(
      b.name.slice(0, 33).padEnd(34),
      String(b.units ?? '–').padStart(14),
      String(o?.units ?? (o ? 'none' : 'MISSING')).padStart(14),
      (o ? pct(b.units, o.units) : '').padStart(9),
      ' ', o?.unitsSource ?? '',
    );
  }
  for (const extra of byKey.values()) console.log(`${extra.name.slice(0, 33).padEnd(34)} ${'–'.padStart(14)} ${String(extra.units).padStart(14)}   EXTRA ROW`);
  console.log(`Found ${found}/${base.length} holdings · units within 1%: ${unitsOk}/${base.length}` +
    ' (rows with units from today\'s price are filled in after ticker matching, so show "none" here)');
}

(async () => {
  const [basePath, ...rest] = files.map(f => path.resolve(f));
  const baseBuf = fs.readFileSync(basePath);
  const { text, scanned } = await extractPdfText(baseBuf);
  if (scanned) usage('The baseline must be a text PDF, not a scan.');

  const base = await run('Baseline (text PDF)', text);

  if (rest.length) {
    const upload = parseFiles(rest.map(f => ({ data: fs.readFileSync(f).toString('base64') })));
    if (upload.kind !== 'images') usage('Files after the baseline must be screenshots.');
    const rows = await run(`Screenshots (${rest.length})`, { kind: 'images', blocks: imageBlocks(upload.images) });
    compare('Screenshots', base, rows);
  }
  if (opt.scan) {
    const rows = await run('Baseline PDF read as a scan', { kind: 'scan', blocks: pdfBlocks(baseBuf) });
    compare('Scan', base, rows);
  }
})().catch(err => { console.error(err.message); process.exit(1); });
