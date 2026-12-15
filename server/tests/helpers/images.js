'use strict';

/** The smallest byte sequences that really are a PNG / JPEG of a given size. */

function png(width, height) {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  head[24] = 8;
  head[25] = 2;
  return head;
}

function jpeg(width, height) {
  // SOI, an APP1 segment (cameras put EXIF here, so the size is never at a
  // fixed offset), then the SOF0 frame header that carries the dimensions.
  const app1 = Buffer.alloc(4 + 40);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(42, 2);
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])]);
}

module.exports = { png, jpeg };
