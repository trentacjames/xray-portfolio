const test = require('node:test');
const assert = require('node:assert');
const { detectType, parseFiles, imageBlocks, InputError, MAX_TOTAL_BYTES } = require('../src/extract/input');
const { fakeStatement, fakePng, fakeJpeg, fakeWebp, fakeExe, asFile } = require('./fixtures');

test('detects file types from their first bytes', async () => {
  assert.equal(detectType(await fakeStatement()), 'application/pdf');
  assert.equal(detectType(fakePng()), 'image/png');
  assert.equal(detectType(fakeJpeg()), 'image/jpeg');
  assert.equal(detectType(fakeWebp()), 'image/webp');
  assert.equal(detectType(fakeExe()), null);
  assert.equal(detectType(Buffer.from('short')), null);
});

const rejects = (files, status, re) => assert.throws(() => parseFiles(files), e => e instanceof InputError && e.status === status && re.test(e.message));

test('accepts one PDF or 1 to 5 images', async () => {
  assert.equal(parseFiles([asFile(await fakeStatement())]).kind, 'pdf');
  const out = parseFiles([asFile(fakePng()), asFile(fakeJpeg()), asFile(fakeWebp())]);
  assert.equal(out.kind, 'images');
  assert.deepEqual(out.images.map(i => i.mediaType), ['image/png', 'image/jpeg', 'image/webp']);
  // data: URL prefixes from the browser are fine
  assert.equal(parseFiles([{ data: 'data:image/png;base64,' + fakePng().toString('base64') }]).kind, 'images');
});

test('rejects bad uploads', async () => {
  rejects([], 400, /Choose/);
  rejects(undefined, 400, /Choose/);
  rejects(Array(6).fill(asFile(fakePng())), 413, /up to 5/);
  rejects([asFile(fakePng()), asFile(await fakeStatement())], 400, /Not both/);
  rejects([asFile(fakeExe())], 415, /not a PDF, PNG/);  // the name or claimed type does not matter
  rejects([{ data: 'not base64!!' }], 400, /could not be read/);
  rejects([asFile(Buffer.concat([fakePng(), Buffer.alloc(MAX_TOTAL_BYTES)]))], 413, /3MB/);
});

test('image blocks keep the chosen order and label each screenshot', () => {
  const blocks = imageBlocks([{ mediaType: 'image/png', buffer: fakePng() }, { mediaType: 'image/jpeg', buffer: fakeJpeg() }]);
  assert.match(blocks[0].text, /2 screenshots of one investment account, in order/);
  assert.deepEqual(blocks.map(b => b.type), ['text', 'text', 'image', 'text', 'image']);
  assert.equal(blocks[2].source.media_type, 'image/png');
  assert.equal(blocks[4].source.media_type, 'image/jpeg');
  assert.match(blocks[3].text, /Screenshot 2 of 2/);
});
