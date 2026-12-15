/**
 * What an uploaded file really is, read from its own bytes.
 *
 * The type a browser sends is a claim, and so is the file name. This reads the
 * signature and the header that carries the dimensions, for the two formats we
 * accept, and answers null for everything else (including a cut-off file).
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Start-of-frame markers. C4, C8 and CC share the range but are tables, not frames.
const isFrameMarker = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

function readJpeg(buffer) {
  let at = 2;
  while (at + 9 <= buffer.length) {
    if (buffer[at] !== 0xff) return null;
    const marker = buffer[at + 1];
    if (marker === 0xff) { at += 1; continue; } // padding
    if (isFrameMarker(marker)) {
      return { type: 'jpeg', height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) };
    }
    const length = buffer.readUInt16BE(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

/** @returns {{ type: 'png'|'jpeg', width: number, height: number } | null} */
function readImageInfo(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)
    && buffer.toString('latin1', 12, 16) === 'IHDR') {
    return { type: 'png', width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) return readJpeg(buffer);
  return null;
}

module.exports = { readImageInfo };
