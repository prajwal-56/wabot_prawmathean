import { randomUUID } from 'crypto';

/**
 * Injects WhatsApp sticker pack metadata (as an EXIF chunk) into a WebP buffer.
 *
 * Uses the exact raw-TIFF EXIF format expected by WhatsApp mobile (Android & iOS)
 * and used by raganork-md (`plugins/utils/mediaProcessors.js` -> `addExif`):
 *  - NO "Exif\0\0" prefix (starts directly with little-endian TIFF header "II*\0")
 *  - Custom WhatsApp TIFF tag 0x5741 ("AW", bytes 0x41 0x57 LE), type UNDEFINED (7)
 *  - Value offset 0x16 (22 bytes), followed directly by UTF-8 JSON
 *
 * Also enforces WebP Extended File Format rules:
 *  - Strips/replaces any existing EXIF chunk (never creates duplicate EXIF chunks)
 *  - Sets VP8X EXIF flag (bit 3, 0x08), preserving all other VP8X flags (e.g. ANIM/ALPH)
 *  - Places EXIF after image bitstream chunks (and before XMP if present)
 *  - Pads odd-length chunk payloads to even byte boundaries
 */
export async function addStickerMetadata(webpBuffer, packName, authorName, _isAnimated = false) {
  const json = JSON.stringify({
    'sticker-pack-id':        randomUUID(),
    'sticker-pack-name':      packName ?? '',
    'sticker-pack-publisher': authorName ?? '',
    'emojis':                 ['🎭'],
    'android-app-store-link': '',
    'ios-app-store-link':     '',
  });

  try {
    return injectExif(webpBuffer, json);
  } catch (err) {
    console.warn('[metadata] EXIF injection failed, sending without metadata:', err.message);
    return webpBuffer;
  }
}

// ─────────────────────────────────────────────────────────────────────────────

/** VP8X flags byte (byte 0 of the 4-byte LE flags field) */
const VP8X_EXIF_FLAG = 0x08; // bit 3 — EXIF metadata present

/**
 * Builds WhatsApp's raw TIFF EXIF payload matching raganork-md's `addExif`:
 *   Byte 0–1  : 49 49 ("II" = little-endian)
 *   Byte 2–3  : 2A 00 (TIFF magic 42)
 *   Byte 4–7  : 08 00 00 00 (IFD0 offset = 8)
 *   Byte 8–9  : 01 00 (1 IFD entry)
 *   Byte 10–11: 41 57 (tag 0x5741 = "AW", WhatsApp sticker metadata)
 *   Byte 12–13: 07 00 (type 7 = UNDEFINED)
 *   Byte 14–17: count = jsonBuf.length (UInt32LE)
 *   Byte 18–21: 16 00 00 00 (value offset = 22 = 0x16)
 *   Byte 22+  : UTF-8 JSON string
 */
function buildExifPayload(jsonString) {
  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
    0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const jsonBuf = Buffer.from(jsonString, 'utf8');
  const exif = Buffer.concat([exifAttr, jsonBuf]);
  exif.writeUInt32LE(jsonBuf.length, 14);
  return exif;
}

/** Pack a WebP chunk: FourCC(4) + size-LE(4) + payload + optional pad byte */
function makeChunk(fourCC, payload) {
  const hdr = Buffer.alloc(8);
  hdr.write(fourCC, 0, 'ascii');
  hdr.writeUInt32LE(payload.length, 4);
  const pad = payload.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([hdr, payload, pad]);
}

/** Parse all RIFF chunks inside a WebP buffer (starting at offset 12). */
function parseWebpChunks(webpBuffer) {
  const chunks = [];
  let offset = 12;

  while (offset + 8 <= webpBuffer.length) {
    const fourCC = webpBuffer.toString('ascii', offset, offset + 4);
    const size = webpBuffer.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;

    if (payloadEnd > webpBuffer.length) {
      throw new Error(`Truncated WebP chunk "${fourCC}"`);
    }

    chunks.push({
      fourCC,
      payload: webpBuffer.subarray(payloadStart, payloadEnd),
    });

    offset = payloadEnd + (size % 2);
  }

  return chunks;
}

/** Read canvas dimensions from a VP8 or VP8L chunk payload. */
function readCanvasSize(chunk) {
  if (chunk.fourCC === 'VP8 ') {
    if (chunk.payload.length < 10) throw new Error('Invalid VP8 chunk');
    // Offset 3..5 is frame start code 0x9D 0x01 0x2A; offset 6/8 hold 14-bit width/height
    return {
      width: chunk.payload.readUInt16LE(6) & 0x3fff,
      height: chunk.payload.readUInt16LE(8) & 0x3fff,
    };
  }
  if (chunk.fourCC === 'VP8L') {
    if (chunk.payload.length < 5) throw new Error('Invalid VP8L chunk');
    // Offset 0 is signature 0x2F; bits 0-13 = width-1, bits 14-27 = height-1
    const bits = chunk.payload.readUInt32LE(1);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }
  throw new Error(`Unsupported WebP chunk type: "${chunk.fourCC}"`);
}

/**
 * Spec-compliant EXIF injection/replacement into any WebP variant:
 *   - Removes any existing EXIF chunk(s) to prevent duplicates
 *   - Ensures a VP8X chunk is first with EXIF flag (bit 3) set
 *   - Inserts the new EXIF chunk after image/animation chunks (and before XMP if present)
 */
function injectExif(webpBuffer, jsonString) {
  if (
    !Buffer.isBuffer(webpBuffer) ||
    webpBuffer.length < 20 ||
    webpBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    webpBuffer.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new Error('Not a valid WebP buffer');
  }

  const parsedChunks = parseWebpChunks(webpBuffer);
  if (parsedChunks.length === 0) throw new Error('WebP contains no chunks');

  const exifChunk = makeChunk('EXIF', buildExifPayload(jsonString));
  const outChunks = [];
  let hasVp8x = false;

  // Separate existing XMP chunk so EXIF is placed before XMP per WebP spec
  const xmpChunks = [];

  for (const chunk of parsedChunks) {
    if (chunk.fourCC === 'EXIF') continue; // replace existing EXIF
    if (chunk.fourCC === 'XMP ') {
      xmpChunks.push(makeChunk(chunk.fourCC, chunk.payload));
      continue;
    }
    if (chunk.fourCC === 'VP8X') {
      const payload = Buffer.from(chunk.payload);
      if (payload.length < 10) throw new Error('Invalid VP8X chunk');
      payload[0] |= VP8X_EXIF_FLAG;
      outChunks.push(makeChunk('VP8X', payload));
      hasVp8x = true;
      continue;
    }
    outChunks.push(makeChunk(chunk.fourCC, chunk.payload));
  }

  if (!hasVp8x) {
    const imageChunk = parsedChunks.find(c => c.fourCC === 'VP8 ' || c.fourCC === 'VP8L');
    if (!imageChunk) {
      throw new Error(`Unsupported WebP chunk layout: "${parsedChunks[0].fourCC}"`);
    }
    const { width, height } = readCanvasSize(imageChunk);
    const vp8xPayload = Buffer.alloc(10);
    vp8xPayload.writeUInt32LE(VP8X_EXIF_FLAG, 0);
    vp8xPayload.writeUIntLE(width - 1, 4, 3);
    vp8xPayload.writeUIntLE(height - 1, 7, 3);
    outChunks.unshift(makeChunk('VP8X', vp8xPayload));
  }

  outChunks.push(exifChunk, ...xmpChunks);

  const body = Buffer.concat(outChunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');

  return Buffer.concat([header, body]);
}
