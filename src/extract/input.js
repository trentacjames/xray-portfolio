// Checks uploaded files and works out what kind of upload this is:
// one PDF, or 1 to 5 screenshots of one account. File types come from the
// first bytes of each file, never from the name or the type the browser claims.
// Files only ever live in memory.

const MAX_IMAGES = 5;
const MAX_TOTAL_BYTES = 3 * 1024 * 1024; // decoded size, before base64

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Returns 'application/pdf', 'image/png', 'image/jpeg', 'image/webp' or null
function detectType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

// files: [{ data: base64 string }] from the JSON body.
// Returns { kind: 'pdf', buffer } or { kind: 'images', images: [{ mediaType, buffer }] }.
function parseFiles(files) {
  if (!Array.isArray(files) || !files.length) throw new InputError('Choose a PDF statement or up to 5 screenshots.');
  if (files.length > MAX_IMAGES) throw new InputError(`You can upload up to ${MAX_IMAGES} screenshots at a time.`, 413);

  let total = 0;
  const parsed = files.map((f, i) => {
    const data = typeof f?.data === 'string' ? f.data.replace(/^data:[^,]*,/, '').replace(/\s/g, '') : '';
    if (!data || !BASE64_RE.test(data)) throw new InputError(`File ${i + 1} could not be read.`);
    const buffer = Buffer.from(data, 'base64');
    total += buffer.length;
    if (total > MAX_TOTAL_BYTES) throw new InputError('The files add up to more than 3MB.', 413);
    const mediaType = detectType(buffer);
    if (!mediaType) throw new InputError(`File ${i + 1} is not a PDF, PNG, JPEG or WebP.`, 415);
    return { mediaType, buffer };
  });

  const pdfs = parsed.filter(p => p.mediaType === 'application/pdf');
  if (pdfs.length) {
    if (parsed.length > 1) throw new InputError('Upload one PDF on its own, or screenshots only. Not both.');
    return { kind: 'pdf', buffer: pdfs[0].buffer };
  }
  return { kind: 'images', images: parsed };
}

// Content blocks for Claude, in the order the user chose the screenshots
function imageBlocks(images) {
  const n = images.length;
  const blocks = [{
    type: 'text',
    text: n === 1
      ? 'Below is a screenshot of one investment account.'
      : `Below are ${n} screenshots of one investment account, in order (for example, scrolling down the app). The same holding may appear in more than one screenshot: record it once.`,
  }];
  images.forEach((img, i) => {
    if (n > 1) blocks.push({ type: 'text', text: `Screenshot ${i + 1} of ${n}:` });
    blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.buffer.toString('base64') } });
  });
  return blocks;
}

function pdfBlocks(buffer) {
  return [
    { type: 'text', text: 'Below is a scanned or image-only statement PDF.' },
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } },
  ];
}

module.exports = { detectType, parseFiles, imageBlocks, pdfBlocks, InputError, MAX_IMAGES, MAX_TOTAL_BYTES };
