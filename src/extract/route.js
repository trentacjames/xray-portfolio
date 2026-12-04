// POST /api/extract        statement upload, code in X-Access-Code. Two body formats:
//                          - JSON { files: [{ data: base64 }] }: one PDF, or 1 to 5 screenshots
//                          - raw PDF (Content-Type: application/pdf), kept for older clients
// POST /api/extract/verify check the access code only (no AI call, no cost)
//
// Text PDFs: the text is read in memory and sent to Claude.
// Scanned PDFs and screenshots: the file itself is sent to Claude to read.
// Nothing is stored or logged: no file, no text, no extracted holdings.

const express = require('express');
const { checkAccess } = require('./access');
const { extractPdfText, PdfError } = require('./pdf-text');
const { extractHoldings } = require('./claude');
const { validateExtraction, rowStatus } = require('./checks');
const { matchRows } = require('./match');
const { parseFiles, imageBlocks, pdfBlocks, InputError, MAX_TOTAL_BYTES } = require('./input');

const MAX_PDF_BYTES = MAX_TOTAL_BYTES;
// 3MB of files is about 4MB as base64; stays under Vercel's ~4.5MB request limit
const MAX_JSON_BYTES = Math.ceil(MAX_TOTAL_BYTES * 4 / 3) + 64 * 1024;

function createExtractRouter({ quoteMany, search, extract = extractHoldings, readPdf = extractPdfText, today } = {}) {
  const router = express.Router();

  const guard = (req, res, next) => {
    const denied = checkAccess(req);
    if (denied) return res.status(denied.status).json({ error: denied.error });
    next();
  };

  router.post('/verify', guard, (req, res) => res.json({ ok: true }));

  // Turns the request into what Claude gets: text, or content blocks for images and scans
  async function readUpload(req) {
    let upload;
    if (req.is('application/json')) {
      upload = parseFiles(req.body?.files);
    } else if (Buffer.isBuffer(req.body) && req.body.length) {
      upload = { kind: 'pdf', buffer: req.body }; // readPdf checks it really is a PDF
    } else {
      throw new InputError('Send a PDF statement or screenshots.');
    }

    if (upload.kind === 'images') {
      return { input: { kind: 'images', blocks: imageBlocks(upload.images) }, inputKind: 'images', pageCount: upload.images.length };
    }
    const { text, pageCount, scanned } = await readPdf(upload.buffer);
    if (scanned) return { input: { kind: 'scan', blocks: pdfBlocks(upload.buffer) }, inputKind: 'scan', pageCount };
    return { input: text, inputKind: 'text', pageCount };
  }

  router.post('/',
    guard,
    express.raw({ type: 'application/pdf', limit: MAX_PDF_BYTES }),
    express.json({ limit: MAX_JSON_BYTES }),
    async (req, res) => {
      const started = Date.now();
      try {
        const { input, inputKind, pageCount } = await readUpload(req);
        const ai = await extract(input);
        const { rows, warnings } = validateExtraction(ai.statement, ai.rows, {
          today: today ? today() : new Date(),
          fromImage: inputKind !== 'text',
        });
        await matchRows(rows, { quoteMany, search });
        for (const r of rows) r.status = rowStatus(r);

        // Log counts only, never content
        console.log(`[${new Date().toISOString()}] POST /api/extract input=${inputKind} pages=${pageCount} rows=${rows.length} ` +
          `tokens=${ai.usage?.input_tokens ?? '?'}/${ai.usage?.output_tokens ?? '?'} ms=${Date.now() - started}`);

        res.json({
          statement: {
            platform: ai.statement.platform || null,
            accountLabel: ai.statement.account_label || null,
            date: ai.statement.statement_date || null,
            currency: ai.statement.account_currency || null,
            totalValue: ai.statement.total_value ?? null,
          },
          rows,
          warnings,
          inputKind,
          pageCount,
          model: ai.model,
          usage: ai.usage,
          estCostUsd: ai.estCostUsd,
        });
      } catch (err) {
        if (err instanceof PdfError || err instanceof InputError) return res.status(err.status).json({ error: err.message });
        console.error('Extract failed:', err.status || '', err.message);
        const status = err.status === 429 || err.status === 529 ? 503 : 502;
        res.status(status).json({ error: status === 503
          ? 'The AI service is busy. Try again in a minute.'
          : 'Could not extract holdings from this upload.' });
      }
    });

  // Body too large, broken JSON, etc.
  router.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The upload is larger than 3MB.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The upload could not be read.' });
    next(err);
  });

  return router;
}

module.exports = { createExtractRouter, MAX_PDF_BYTES, MAX_JSON_BYTES };
