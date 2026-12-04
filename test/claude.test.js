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

test('falls back to tool_choice auto when a model refuses a forced tool call', async () => {
  const { _resetToolChoiceCache } = require('../src/extract/claude');
  _resetToolChoiceCache();
  const choices = [];
  const client = { messages: { create: async req => {
    choices.push(req.tool_choice.type);
    if (req.tool_choice.type === 'tool') {
      const err = new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"tool_choice: type \\"tool\\" and \\"any\\" are not supported for this model."}}');
      err.status = 400;
      throw err;
    }
    return { stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 },
      content: [{ type: 'text', text: 'Recording.' }, { type: 'tool_use', name: 'record_statement', input: { platform: 'Sanlam', holdings: [{ name: 'X' }] } }] };
  } } };
  const out = await extractHoldings({ kind: 'scan', blocks: [{ type: 'text', text: 'x' }] }, { client, model: 'm-auto' });
  assert.deepEqual(choices, ['tool', 'auto']);
  assert.equal(out.rows.length, 1);
  assert.equal(out.statement.platform, 'Sanlam');

  // Remembered: the next call goes straight to auto
  await extractHoldings({ kind: 'scan', blocks: [{ type: 'text', text: 'x' }] }, { client, model: 'm-auto' });
  assert.deepEqual(choices, ['tool', 'auto', 'auto']);
});

test('other API errors are not retried', async () => {
  const { _resetToolChoiceCache } = require('../src/extract/claude');
  _resetToolChoiceCache();
  let calls = 0;
  const client = { messages: { create: async () => { calls++; const e = new Error('400 bad image'); e.status = 400; throw e; } } };
  await assert.rejects(extractHoldings('text', { client, model: 'm2' }), /bad image/);
  assert.equal(calls, 1);
});

test('auto mode with no tool call is a clear error', async () => {
  const { _resetToolChoiceCache } = require('../src/extract/claude');
  _resetToolChoiceCache();
  const client = { messages: { create: async req => {
    if (req.tool_choice.type === 'tool') { const e = new Error('tool_choice not supported'); e.status = 400; throw e; }
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I could not read it.' }] };
  } } };
  await assert.rejects(extractHoldings('text', { client, model: 'm3' }), /did not return any holdings/);
});
