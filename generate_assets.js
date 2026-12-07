
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function createPng(width, height, r, g, b, a = 255) {
  // PNG signature
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData.writeUInt8(8, 8); // bit depth 8
  ihdrData.writeUInt8(6, 9); // RGBA
  ihdrData.writeUInt8(0, 10); // compression
  ihdrData.writeUInt8(0, 11); // filter
  ihdrData.writeUInt8(0, 12); // interlace

  const ihdrChunk = makeChunk('IHDR', ihdrData);

  // Raw uncompressed bitmap data with scanline filter bytes (0 = None)
  const rowSize = 1 + width * 4;
  const rawData = Buffer.alloc(height * rowSize);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowSize;
    rawData[rowOffset] = 0; // Filter: None
    for (let x = 0; x < width; x++) {
      const pixelOffset = rowOffset + 1 + x * 4;
      rawData[pixelOffset] = r;
      rawData[pixelOffset + 1] = g;
      rawData[pixelOffset + 2] = b;
      rawData[pixelOffset + 3] = a;
    }
  }

  const compressedData = zlib.deflateSync(rawData);
  const idatChunk = makeChunk('IDAT', compressedData);
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

function makeChunk(type, data) {
  const length = data.length;
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(length, 0);

  const crcBuf = Buffer.alloc(4);
  const crc = calculateCrc(Buffer.concat([typeBuf, data]));
  crcBuf.writeUInt32BE(crc, 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

// CRC32 table
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    if (c & 1) c = 0xedb88320 ^ (c >>> 1);
    else c = c >>> 1;
  }
  crcTable[n] = c;
}

function calculateCrc(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// Generate for client-mobile-app
const clientAssetsDir = path.join(__dirname, 'client-mobile-app', 'assets');
fs.mkdirSync(clientAssetsDir, { recursive: true });

// Dark green branding color: #1b4d32 -> (27, 77, 50)
const iconPng = createPng(512, 512, 27, 77, 50);
const faviconPng = createPng(64, 64, 46, 125, 82);
const splashPng = createPng(1024, 1024, 27, 77, 50);

fs.writeFileSync(path.join(clientAssetsDir, 'icon.png'), iconPng);
fs.writeFileSync(path.join(clientAssetsDir, 'adaptive-icon.png'), iconPng);
fs.writeFileSync(path.join(clientAssetsDir, 'splash.png'), splashPng);
fs.writeFileSync(path.join(clientAssetsDir, 'favicon.png'), faviconPng);

// Generate for master-authenticator-app
const authAssetsDir = path.join(__dirname, 'master-authenticator-app', 'assets');
fs.mkdirSync(authAssetsDir, { recursive: true });

fs.writeFileSync(path.join(authAssetsDir, 'icon.png'), iconPng);
fs.writeFileSync(path.join(authAssetsDir, 'adaptive-icon.png'), iconPng);
fs.writeFileSync(path.join(authAssetsDir, 'splash.png'), splashPng);
fs.writeFileSync(path.join(authAssetsDir, 'favicon.png'), faviconPng);

console.log('✔ All mobile icon & splash assets generated successfully!');
