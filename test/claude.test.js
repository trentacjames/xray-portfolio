const test = require('node:test');
const assert = require('node:assert');
const { extractHoldings } = require('../src/extract/claude');

test('forces the schema tool and reads its result', async () => {
  let sent;
  const client = { messages: { create: async req => {
    sent = req;
    return { stop_reason: 'tool_use', usage: { input_tokens: 3000, output_tokens: 800 },
      content: [{ type: 'tool_use', name: 'record_statement', input: { platform: 'X', holdings: [{ name: 'A' }] } }] };
  } } };
  const out = await extractHoldings('statement text', { client, model: 'claude-haiku-5-5' });
  assert.deepEqual(sent.tool_choice, { type: 'tool', name: 'record_statement' });
  assert.match(sent.messages[0].content, /<statement_text>/);
  assert.equal(out.rows.length, 1);
  assert.equal(out.statement.platform, 'X');
  assert.ok(Math.abs(out.estCostUsd - 0.0007) < 1e-9);
});

test('screenshots and scans go as content blocks to the image model', async () => {
  let sent;
  const client = { messages: { create: async req => {
    sent = req;
    return { stop_reason: 'tool_use', usage: { input_tokens: 5000, output_tokens: 500 },
      content: [{ type: 'tool_use', name: 'record_statement', input: { holdings: [] } }] };
  } } };
  const blocks = [{ type: 'text', text: 'Below is a screenshot.' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }];
  delete process.env.XRAY_EXTRACT_MODEL_IMAGES;
  const out = await extractHoldings({ kind: 'images', blocks }, { client });
  assert.deepEqual(sent.messages[0].content, blocks);
  assert.equal(sent.model, 'claude-sonnet-5-5');
  assert.equal(out.model, 'claude-sonnet-5-5');

  process.env.XRAY_EXTRACT_MODEL_IMAGES = 'claude-haiku-5-5';
  await extractHoldings({ kind: 'scan', blocks }, { client });
  assert.equal(sent.model, 'claude-haiku-5-5');
  delete process.env.XRAY_EXTRACT_MODEL_IMAGES;

  await assert.rejects(extractHoldings({ kind: 'images', blocks: [] }, { client }), /Nothing to extract/);
});

test('prompt keeps fractional units and leaves missing units null', () => {
  const { SYSTEM, TOOL } = require('../src/extract/claude');
  assert.match(SYSTEM, /fractional/);
  assert.match(SYSTEM, /set units to null/);
  assert.match(TOOL.input_schema.properties.holdings.items.properties.units.description, /every decimal place/);
});
