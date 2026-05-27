/**
 * 简易 PNG 图标生成器
 * 生成纯色方块图标用于扩展
 */
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function createPNG(width, height, r, g, b) {
  // PNG 签名
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;  // bit depth
  ihdrData[9] = 2;  // color type: RGB
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = createChunk('IHDR', ihdrData);

  // IDAT chunk - raw pixel data
  const rawData = Buffer.alloc(height * (1 + width * 3)); // filter byte + RGB per row
  for (let y = 0; y < height; y++) {
    const rowOffset = y * (1 + width * 3);
    rawData[rowOffset] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const pxOffset = rowOffset + 1 + x * 3;

      // Draw a simple puzzle-piece-like icon with gradient
      const cx = width / 2, cy = height / 2;
      const dx = (x - cx) / cx;
      const dy = (y - cy) / cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      // Outer rounded rect (simplified)
      const edgeDist = Math.max(
        Math.abs(x / width - 0.5) * 2,
        Math.abs(y / height - 0.5) * 2
      );

      // Purple-blue gradient with inner highlight
      const baseR = 124, baseG = 140, baseB = 248;
      const highlightR = 192, highlightG = 132, highlightB = 252;

      const t = Math.min(1, Math.max(0, (1 - dist) * 1.5));
      const pr = Math.floor(baseR + (highlightR - baseR) * t);
      const pg = Math.floor(baseG + (highlightG - baseG) * t);
      const pb = Math.floor(baseB + (highlightB - baseB) * t);

      // Corner rounding
      const cornerRadius = 0.2;
      const inCorner = edgeDist > (1 - cornerRadius);
      let alpha = 1.0;
      if (inCorner) {
        const cornerDist = Math.sqrt(
          Math.pow(Math.abs(x / width - 0.5) * 2 - (1 - cornerRadius), 2) +
          Math.pow(Math.abs(y / height - 0.5) * 2 - (1 - cornerRadius), 2)
        ) / cornerRadius;
        alpha = 1 - Math.min(1, Math.max(0, cornerDist));
      }

      rawData[pxOffset + 0] = Math.floor(pr * alpha + 30 * (1 - alpha)); // R
      rawData[pxOffset + 1] = Math.floor(pg * alpha + 30 * (1 - alpha)); // G
      rawData[pxOffset + 2] = Math.floor(pb * alpha + 46 * (1 - alpha)); // B
    }
  }

  const compressed = zlib.deflateSync(rawData);
  const idat = createChunk('IDAT', compressed);

  // IEND chunk
  const iend = createChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

function createChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const typeBuffer = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuffer, data]);

  // CRC32
  const crc = crc32(crcInput);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc, 0);

  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      if (crc & 1) {
        crc = (crc >>> 1) ^ 0xEDB88320;
      } else {
        crc = crc >>> 1;
      }
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// 生成三种尺寸
const iconsDir = path.join(__dirname, '..', 'icons');
const sizes = [
  { name: 'icon16.png', size: 16 },
  { name: 'icon48.png', size: 48 },
  { name: 'icon128.png', size: 128 },
];

for (const { name, size } of sizes) {
  const png = createPNG(size, size);
  fs.writeFileSync(path.join(iconsDir, name), png);
  console.log(`Generated ${name} (${size}x${size})`);
}

console.log('Icons generated successfully!');
