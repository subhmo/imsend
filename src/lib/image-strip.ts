export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export type ImageFormat = "jpeg" | "png" | "webp" | "gif" | "avif";

export type ImageMimeType =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/gif"
  | "image/avif";

export interface StripResult {
  data: Uint8Array;
  format: ImageFormat;
  mime: ImageMimeType;
}

export class ImageValidationError extends Error {
  readonly status: 400 | 413 | 415;
  readonly code: string;

  constructor(status: 400 | 413 | 415, code: string, message: string) {
    super(message);
    this.name = "ImageValidationError";
    this.status = status;
    this.code = code;
  }
}

const FORMAT_TO_MIME: Record<ImageFormat, ImageMimeType> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

const PNG_SIGNATURE = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const PNG_KEEP_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "bKGD",
  "sBIT",
  "cICP",
  "mDCV",
  "cLLI",
  "acTL",
  "fcTL",
  "fdAT",
]);

const WEBP_KEEP_CHUNKS = new Set([
  "VP8X",
  "ICCP",
  "ANIM",
  "ANMF",
  "ALPH",
  "VP8 ",
  "VP8L",
]);

const GIF_KEEP_APP_IDS = new Set(["NETSCAPE2.0", "ANIMEXTS1.0"]);

const ICC_PROFILE_HEADER = new Uint8Array([
  0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00,
]);

const ADOBE_HEADER = new Uint8Array([0x41, 0x64, 0x6f, 0x62, 0x65]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const textDecoder = new TextDecoder("ascii");

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return textDecoder.decode(bytes.subarray(start, end));
}

function bytesEqual(
  bytes: Uint8Array,
  offset: number,
  expected: Uint8Array,
): boolean {
  if (offset + expected.length > bytes.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) {
      return false;
    }
  }
  return true;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function readU64BE(bytes: Uint8Array, offset: number): number {
  const high = readU32BE(bytes, offset);
  const low = readU32BE(bytes, offset + 4);
  const value = high * 0x100000000 + low;
  if (!Number.isSafeInteger(value)) {
    throw new ImageValidationError(
      415,
      "unsupported_media_type",
      "malformed container size",
    );
  }
  return value;
}

function readUIntBE(bytes: Uint8Array, offset: number, size: number): number {
  if (size === 0) return 0;
  if (size === 1) return bytes[offset];
  if (size === 2) return readU16BE(bytes, offset);
  if (size === 4) return readU32BE(bytes, offset);
  if (size === 8) return readU64BE(bytes, offset);
  let value = 0;
  for (let i = 0; i < size; i++) {
    value = value * 256 + bytes[offset + i];
  }
  return value;
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function writeU32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function writeUIntBE(
  target: Uint8Array,
  offset: number,
  size: number,
  value: number,
): void {
  if (size === 0) return;
  if (value < 0 || !Number.isSafeInteger(value)) {
    throw new ImageValidationError(
      415,
      "unsupported_media_type",
      "invalid container offset",
    );
  }
  let v = value;
  for (let i = size - 1; i >= 0; i--) {
    target[offset + i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  if (v !== 0) {
    throw new ImageValidationError(
      415,
      "unsupported_media_type",
      "container offset overflow",
    );
  }
}

function crc32(bytes: Uint8Array, offset: number, length: number): number {
  let c = 0xffffffff;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) {
    total += chunks[i].length;
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], pos);
    pos += chunks[i].length;
  }
  return out;
}

export async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number = MAX_UPLOAD_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.length === 0) {
        continue;
      }
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ImageValidationError(
          413,
          "payload_too_large",
          `image exceeds ${Math.floor(maxBytes / (1024 * 1024))} MB limit`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return concatBytes(chunks);
}

export function detectImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }

  if (bytes.length >= 8 && bytesEqual(bytes, 0, PNG_SIGNATURE)) {
    return "png";
  }

  if (
    bytes.length >= 12 &&
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 12) === "WEBP"
  ) {
    return "webp";
  }

  if (bytes.length >= 6) {
    const sig = ascii(bytes, 0, 6);
    if (sig === "GIF87a" || sig === "GIF89a") {
      return "gif";
    }
  }

  if (bytes.length >= 16 && ascii(bytes, 4, 8) === "ftyp") {
    const boxSize = readU32BE(bytes, 0);
    if (boxSize >= 16 && boxSize <= bytes.length) {
      const major = ascii(bytes, 8, 12);
      if (major === "avif" || major === "avis") {
        return "avif";
      }
      for (let pos = 16; pos + 4 <= boxSize; pos += 4) {
        const brand = ascii(bytes, pos, pos + 4);
        if (brand === "avif" || brand === "avis") {
          return "avif";
        }
      }
    }
  }

  return null;
}

function invalidMedia(message = "unsupported or malformed image"): never {
  throw new ImageValidationError(415, "unsupported_media_type", message);
}

function stripJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    invalidMedia("invalid jpeg header");
  }

  const out: Uint8Array[] = [bytes.subarray(0, 2)];
  let pos = 2;
  let sawSof = false;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      invalidMedia("invalid jpeg marker stream");
    }

    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos++;
    }
    if (pos >= bytes.length) {
      invalidMedia("truncated jpeg marker");
    }

    const marker = bytes[pos++];

    if (marker === 0x00) {
      invalidMedia("unexpected stuffed byte in jpeg header");
    }

    // Standalone markers without length field
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(new Uint8Array([0xff, marker]));
      continue;
    }

    if (marker === 0xd8) {
      continue;
    }

    if (marker === 0xd9) {
      invalidMedia("jpeg ended before image scan");
    }

    if (pos + 2 > bytes.length) {
      invalidMedia("truncated jpeg segment length");
    }
    const segLen = readU16BE(bytes, pos);
    if (segLen < 2 || pos + segLen > bytes.length) {
      invalidMedia("invalid jpeg segment length");
    }

    const payloadStart = pos + 2;
    const segEnd = pos + segLen;

    if (marker === 0xda) {
      if (!sawSof || segLen < 6) {
        invalidMedia("invalid jpeg scan header");
      }

      // Scan entropy-coded data through the real EOI marker (FF D9)
      let scanPos = segEnd;
      let eoiEnd = -1;
      while (scanPos < bytes.length) {
        if (bytes[scanPos] !== 0xff) {
          scanPos++;
          continue;
        }
        let next = scanPos + 1;
        while (next < bytes.length && bytes[next] === 0xff) {
          next++;
        }
        if (next >= bytes.length) {
          break;
        }
        const scanMarker = bytes[next];
        if (scanMarker === 0x00 || (scanMarker >= 0xd0 && scanMarker <= 0xd7)) {
          scanPos = next + 1;
          continue;
        }
        if (scanMarker === 0xd9) {
          eoiEnd = next + 1;
          break;
        }
        // Multi-scan / progressive JPEGs can contain DHT/DRI/SOS before final EOI
        if (
          scanMarker === 0xc4 ||
          scanMarker === 0xdb ||
          scanMarker === 0xdd ||
          scanMarker === 0xda
        ) {
          if (next + 3 > bytes.length) {
            invalidMedia("truncated jpeg embedded segment");
          }
          const innerLen = readU16BE(bytes, next + 1);
          if (innerLen < 2 || next + 1 + innerLen > bytes.length) {
            invalidMedia("invalid jpeg embedded segment");
          }
          scanPos = next + 1 + innerLen;
          continue;
        }
        scanPos = next + 1;
      }

      if (eoiEnd === -1) {
        invalidMedia("missing jpeg end-of-image marker");
      }

      out.push(new Uint8Array([0xff, 0xda]));
      out.push(bytes.subarray(pos, eoiEnd));
      return concatBytes(out);
    }

    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      sawSof = true;
    }

    let keep = true;
    if (
      marker === 0xe1 || // APP1 (EXIF, XMP)
      (marker >= 0xe3 && marker <= 0xed) || // APP3..APP13 (IPTC, Photoshop, FlashPix, etc.)
      marker === 0xef || // APP15
      marker === 0xfe // COM (comment)
    ) {
      keep = false;
    } else if (marker === 0xe2) {
      // Preserve ICC_PROFILE segments only
      keep = bytesEqual(bytes, payloadStart, ICC_PROFILE_HEADER);
    } else if (marker === 0xee) {
      // Keep only standard 12-byte Adobe color transform APP14; drop text payloads
      keep =
        segLen === 14 && bytesEqual(bytes, payloadStart, ADOBE_HEADER);
    }

    if (keep) {
      out.push(new Uint8Array([0xff, marker]));
      out.push(bytes.subarray(pos, segEnd));
    }

    pos = segEnd;
  }

  invalidMedia("missing jpeg image scan");
}

function stripPng(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 33 || !bytesEqual(bytes, 0, PNG_SIGNATURE)) {
    invalidMedia("invalid png header");
  }

  const out: Uint8Array[] = [PNG_SIGNATURE];
  let pos = 8;
  let chunkIndex = 0;
  let sawIdat = false;

  while (pos < bytes.length) {
    if (pos + 12 > bytes.length) {
      invalidMedia("truncated png chunk");
    }

    const length = readU32BE(bytes, pos);
    const totalLen = 12 + length;
    if (length > 0x7fffffff || pos + totalLen > bytes.length) {
      invalidMedia("invalid png chunk length");
    }

    const type = ascii(bytes, pos + 4, pos + 8);
    const storedCrc = readU32BE(bytes, pos + 8 + length);
    const computedCrc = crc32(bytes, pos + 4, 4 + length);
    if (storedCrc !== computedCrc) {
      invalidMedia("png chunk crc mismatch");
    }

    if (chunkIndex === 0) {
      if (type !== "IHDR" || length !== 13) {
        invalidMedia("invalid png ihdr chunk");
      }
      const width = readU32BE(bytes, pos + 8);
      const height = readU32BE(bytes, pos + 12);
      if (width === 0 || height === 0) {
        invalidMedia("invalid png dimensions");
      }
    }

    if (type === "IDAT") {
      sawIdat = true;
    }

    if (PNG_KEEP_CHUNKS.has(type)) {
      out.push(bytes.subarray(pos, pos + totalLen));
    }

    pos += totalLen;
    chunkIndex++;

    if (type === "IEND") {
      if (length !== 0 || !sawIdat) {
        invalidMedia("invalid png structure");
      }
      return concatBytes(out);
    }
  }

  invalidMedia("missing png iend chunk");
}

function stripWebp(bytes: Uint8Array): Uint8Array {
  if (
    bytes.length < 20 ||
    ascii(bytes, 0, 4) !== "RIFF" ||
    ascii(bytes, 8, 12) !== "WEBP"
  ) {
    invalidMedia("invalid webp header");
  }

  const riffSize = readU32LE(bytes, 4);
  if (riffSize < 12 || 8 + riffSize > bytes.length) {
    invalidMedia("invalid webp container size");
  }

  const containerEnd = 8 + riffSize;
  const kept: Array<{ fourcc: string; payload: Uint8Array }> = [];
  let hasIccp = false;
  let hasImage = false;
  let pos = 12;

  while (pos < containerEnd) {
    if (pos + 8 > containerEnd) {
      invalidMedia("truncated webp chunk header");
    }
    const fourcc = ascii(bytes, pos, pos + 4);
    const chunkSize = readU32LE(bytes, pos + 4);
    const paddedSize = chunkSize + (chunkSize & 1);
    const payloadStart = pos + 8;
    const chunkEnd = payloadStart + paddedSize;

    if (chunkEnd > containerEnd) {
      invalidMedia("truncated webp chunk payload");
    }

    if (WEBP_KEEP_CHUNKS.has(fourcc)) {
      if (fourcc === "ICCP") {
        hasIccp = true;
      }
      if (fourcc === "VP8 " || fourcc === "VP8L" || fourcc === "ANMF") {
        hasImage = true;
      }
      if (fourcc === "VP8X" && chunkSize < 10) {
        invalidMedia("invalid webp vp8x chunk");
      }
      kept.push({
        fourcc,
        payload: bytes.subarray(payloadStart, payloadStart + chunkSize),
      });
    }

    pos = chunkEnd;
  }

  if (!hasImage) {
    invalidMedia("webp missing image payload");
  }

  let bodySize = 4; // "WEBP"
  for (const chunk of kept) {
    bodySize += 8 + chunk.payload.length + (chunk.payload.length & 1);
  }

  const out = new Uint8Array(8 + bodySize);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  writeU32LE(out, 4, bodySize);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"

  let writePos = 12;
  for (const chunk of kept) {
    for (let i = 0; i < 4; i++) {
      out[writePos + i] = chunk.fourcc.charCodeAt(i);
    }
    writeU32LE(out, writePos + 4, chunk.payload.length);
    writePos += 8;

    if (chunk.fourcc === "VP8X") {
      const vp8x = new Uint8Array(chunk.payload);
      // Clear EXIF (bit 3, 0x08) and XMP (bit 2, 0x04) flags
      vp8x[0] &= ~(0x08 | 0x04);
      if (hasIccp) {
        vp8x[0] |= 0x20;
      } else {
        vp8x[0] &= ~0x20;
      }
      out.set(vp8x, writePos);
    } else {
      out.set(chunk.payload, writePos);
    }

    writePos += chunk.payload.length;
    if ((chunk.payload.length & 1) === 1) {
      out[writePos++] = 0;
    }
  }

  return out;
}

function skipGifSubBlocks(bytes: Uint8Array, start: number): number {
  let pos = start;
  while (true) {
    if (pos >= bytes.length) {
      invalidMedia("truncated gif sub-block");
    }
    const blockSize = bytes[pos++];
    if (blockSize === 0) {
      return pos;
    }
    if (pos + blockSize > bytes.length) {
      invalidMedia("truncated gif sub-block data");
    }
    pos += blockSize;
  }
}

function stripGif(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 14) {
    invalidMedia("invalid gif header");
  }
  const sig = ascii(bytes, 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") {
    invalidMedia("invalid gif signature");
  }

  const width = readU16LE(bytes, 6);
  const height = readU16LE(bytes, 8);
  if (width === 0 || height === 0) {
    invalidMedia("invalid gif dimensions");
  }

  const packed = bytes[10];
  let headerEnd = 13;
  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    headerEnd += gctSize;
    if (headerEnd > bytes.length) {
      invalidMedia("truncated gif global color table");
    }
  }

  const out: Uint8Array[] = [bytes.subarray(0, headerEnd)];
  let pos = headerEnd;
  let sawImage = false;

  while (pos < bytes.length) {
    const introducer = bytes[pos];

    if (introducer === 0x3b) {
      if (!sawImage) {
        invalidMedia("gif contains no image frames");
      }
      out.push(bytes.subarray(pos, pos + 1));
      return concatBytes(out);
    }

    if (introducer === 0x2c) {
      if (pos + 10 > bytes.length) {
        invalidMedia("truncated gif image descriptor");
      }
      const localPacked = bytes[pos + 9];
      let dataPos = pos + 10;
      if ((localPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((localPacked & 0x07) + 1));
        dataPos += lctSize;
        if (dataPos > bytes.length) {
          invalidMedia("truncated gif local color table");
        }
      }
      if (dataPos >= bytes.length) {
        invalidMedia("missing gif lzw minimum code size");
      }
      dataPos += 1;
      const blockEnd = skipGifSubBlocks(bytes, dataPos);
      out.push(bytes.subarray(pos, blockEnd));
      pos = blockEnd;
      sawImage = true;
      continue;
    }

    if (introducer === 0x21) {
      if (pos + 2 > bytes.length) {
        invalidMedia("truncated gif extension");
      }
      const label = bytes[pos + 1];

      if (label === 0xf9) {
        // Graphic Control Extension
        const blockEnd = skipGifSubBlocks(bytes, pos + 2);
        out.push(bytes.subarray(pos, blockEnd));
        pos = blockEnd;
        continue;
      }

      if (label === 0xff) {
        // Application Extension: keep looping extensions only
        if (pos + 3 > bytes.length) {
          invalidMedia("truncated gif application extension");
        }
        const appHeaderSize = bytes[pos + 2];
        const blockEnd = skipGifSubBlocks(bytes, pos + 2);
        if (
          appHeaderSize === 11 &&
          pos + 14 <= bytes.length &&
          GIF_KEEP_APP_IDS.has(ascii(bytes, pos + 3, pos + 14))
        ) {
          out.push(bytes.subarray(pos, blockEnd));
        }
        pos = blockEnd;
        continue;
      }

      // Drop Comment (0xFE), Plain Text (0x01), and unknown metadata extensions
      pos = skipGifSubBlocks(bytes, pos + 2);
      continue;
    }

    invalidMedia("unexpected gif block introducer");
  }

  invalidMedia("missing gif trailer");
}

interface BmffBox {
  type: string;
  start: number;
  headerSize: number;
  end: number;
  payloadStart: number;
  raw: Uint8Array;
}

function parseBmffBoxes(
  bytes: Uint8Array,
  start: number,
  end: number,
): BmffBox[] {
  const boxes: BmffBox[] = [];
  let pos = start;

  while (pos < end) {
    if (pos + 8 > end) {
      invalidMedia("truncated bmff box header");
    }
    const size32 = readU32BE(bytes, pos);
    const type = ascii(bytes, pos + 4, pos + 8);
    let headerSize = 8;
    let boxSize = size32;

    if (size32 === 1) {
      if (pos + 16 > end) {
        invalidMedia("truncated bmff extended box header");
      }
      boxSize = readU64BE(bytes, pos + 8);
      headerSize = 16;
    } else if (size32 === 0) {
      boxSize = end - pos;
    }

    if (boxSize < headerSize || pos + boxSize > end) {
      invalidMedia("invalid bmff box size");
    }

    const boxEnd = pos + boxSize;
    boxes.push({
      type,
      start: pos,
      headerSize,
      end: boxEnd,
      payloadStart: pos + headerSize,
      raw: bytes.subarray(pos, boxEnd),
    });
    pos = boxEnd;
  }

  return boxes;
}

function makeBmffBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  writeU32BE(out, 0, out.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  return out;
}

function makeFullBox(
  type: string,
  version: number,
  flags: number,
  body: Uint8Array,
): Uint8Array {
  const payload = new Uint8Array(4 + body.length);
  payload[0] = version & 0xff;
  payload[1] = (flags >>> 16) & 0xff;
  payload[2] = (flags >>> 8) & 0xff;
  payload[3] = flags & 0xff;
  payload.set(body, 4);
  return makeBmffBox(type, payload);
}

interface ParsedInfeEntry {
  itemId: number;
  itemType: string;
  contentType: string;
  raw: Uint8Array;
}

interface ParsedIinf {
  version: number;
  flags: number;
  entries: ParsedInfeEntry[];
}

function readNullTerminatedAscii(
  bytes: Uint8Array,
  start: number,
  end: number,
): { text: string; next: number } {
  let pos = start;
  while (pos < end && bytes[pos] !== 0) {
    pos++;
  }
  return {
    text: ascii(bytes, start, pos),
    next: pos < end ? pos + 1 : end,
  };
}

function parseIinf(box: BmffBox): ParsedIinf {
  const b = box.raw;
  const p = box.headerSize;
  if (p + 4 > b.length) invalidMedia("truncated iinf box");

  const version = b[p];
  const flags = ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
  let pos = p + 4;

  let entryCount: number;
  if (version === 0) {
    if (pos + 2 > b.length) invalidMedia("truncated iinf count");
    entryCount = readU16BE(b, pos);
    pos += 2;
  } else {
    if (pos + 4 > b.length) invalidMedia("truncated iinf count");
    entryCount = readU32BE(b, pos);
    pos += 4;
  }

  const childBoxes = parseBmffBoxes(b, pos, b.length);
  if (childBoxes.length !== entryCount) {
    invalidMedia("iinf entry count mismatch");
  }

  const entries: ParsedInfeEntry[] = [];
  for (const child of childBoxes) {
    if (child.type !== "infe") {
      entries.push({ itemId: -1, itemType: "", contentType: "", raw: child.raw });
      continue;
    }
    const cb = child.raw;
    const cp = child.headerSize;
    if (cp + 4 > cb.length) invalidMedia("truncated infe box");
    const infeVer = cb[cp];
    let cpos = cp + 4;
    let itemId = -1;
    let itemType = "";
    let contentType = "";

    if (infeVer === 2 || infeVer === 3) {
      if (infeVer === 2) {
        if (cpos + 8 > cb.length) invalidMedia("truncated infe v2");
        itemId = readU16BE(cb, cpos);
        cpos += 4; // id + protection index
      } else {
        if (cpos + 10 > cb.length) invalidMedia("truncated infe v3");
        itemId = readU32BE(cb, cpos);
        cpos += 6; // id + protection index
      }
      itemType = ascii(cb, cpos, cpos + 4);
      cpos += 4;
      const nameRes = readNullTerminatedAscii(cb, cpos, cb.length);
      cpos = nameRes.next;
      if (itemType === "mime" && cpos < cb.length) {
        contentType = readNullTerminatedAscii(cb, cpos, cb.length).text;
      }
    }

    entries.push({ itemId, itemType, contentType, raw: child.raw });
  }

  return { version, flags, entries };
}

function serializeIinf(iinf: ParsedIinf): Uint8Array {
  const countSize = iinf.version === 0 ? 2 : 4;
  const countBuf = new Uint8Array(countSize);
  if (iinf.version === 0) {
    countBuf[0] = (iinf.entries.length >>> 8) & 0xff;
    countBuf[1] = iinf.entries.length & 0xff;
  } else {
    writeU32BE(countBuf, 0, iinf.entries.length);
  }
  const body = concatBytes([countBuf, ...iinf.entries.map((e) => e.raw)]);
  return makeFullBox("iinf", iinf.version, iinf.flags, body);
}

function rewriteIref(box: BmffBox, removedIds: Set<number>): Uint8Array | null {
  const b = box.raw;
  const p = box.headerSize;
  if (p + 4 > b.length) invalidMedia("truncated iref box");

  const version = b[p];
  const flags = ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
  const idSize = version === 0 ? 2 : 4;
  const children = parseBmffBoxes(b, p + 4, b.length);
  const keptChildren: Uint8Array[] = [];

  for (const child of children) {
    const cb = child.raw;
    const cp = child.headerSize;
    if (cp + idSize + 2 > cb.length) invalidMedia("truncated iref entry");

    const fromId = readUIntBE(cb, cp, idSize);
    if (removedIds.has(fromId)) {
      continue;
    }

    const refCount = readU16BE(cb, cp + idSize);
    const refsStart = cp + idSize + 2;
    if (refsStart + refCount * idSize > cb.length) {
      invalidMedia("truncated iref target list");
    }

    const keptTargets: number[] = [];
    for (let i = 0; i < refCount; i++) {
      const targetId = readUIntBE(cb, refsStart + i * idSize, idSize);
      if (!removedIds.has(targetId)) {
        keptTargets.push(targetId);
      }
    }

    if (keptTargets.length === 0) {
      continue;
    }

    const payload = new Uint8Array(idSize + 2 + keptTargets.length * idSize);
    writeUIntBE(payload, 0, idSize, fromId);
    payload[idSize] = (keptTargets.length >>> 8) & 0xff;
    payload[idSize + 1] = keptTargets.length & 0xff;
    for (let i = 0; i < keptTargets.length; i++) {
      writeUIntBE(payload, idSize + 2 + i * idSize, idSize, keptTargets[i]);
    }
    keptChildren.push(makeBmffBox(child.type, payload));
  }

  if (keptChildren.length === 0) {
    return null;
  }

  return makeFullBox("iref", version, flags, concatBytes(keptChildren));
}

interface ParsedIlocExtent {
  extentIndex: number;
  extentOffset: number;
  extentLength: number;
}

interface ParsedIlocItem {
  itemId: number;
  constructionMethod: number;
  dataRefIndex: number;
  baseOffset: number;
  extents: ParsedIlocExtent[];
}

interface ParsedIloc {
  version: number;
  flags: number;
  offsetSize: number;
  lengthSize: number;
  baseOffsetSize: number;
  indexSize: number;
  items: ParsedIlocItem[];
}

function validIlocFieldSize(size: number): boolean {
  return size === 0 || size === 4 || size === 8;
}

function parseIloc(box: BmffBox): ParsedIloc {
  const b = box.raw;
  const p = box.headerSize;
  if (p + 8 > b.length) invalidMedia("truncated iloc box");

  const version = b[p];
  const flags = ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
  let pos = p + 4;

  const offsetSize = (b[pos] >>> 4) & 0x0f;
  const lengthSize = b[pos] & 0x0f;
  const baseOffsetSize = (b[pos + 1] >>> 4) & 0x0f;
  const indexSize =
    version === 1 || version === 2 ? b[pos + 1] & 0x0f : 0;
  pos += 2;

  if (
    !validIlocFieldSize(offsetSize) ||
    !validIlocFieldSize(lengthSize) ||
    !validIlocFieldSize(baseOffsetSize) ||
    !validIlocFieldSize(indexSize)
  ) {
    invalidMedia("unsupported iloc field size");
  }

  const idSize = version === 2 ? 4 : 2;
  const countSize = version === 2 ? 4 : 2;
  if (pos + countSize > b.length) invalidMedia("truncated iloc item count");
  const itemCount = readUIntBE(b, pos, countSize);
  pos += countSize;

  const items: ParsedIlocItem[] = [];
  for (let i = 0; i < itemCount; i++) {
    if (pos + idSize > b.length) invalidMedia("truncated iloc item id");
    const itemId = readUIntBE(b, pos, idSize);
    pos += idSize;

    let constructionMethod = 0;
    if (version === 1 || version === 2) {
      if (pos + 2 > b.length) invalidMedia("truncated iloc method");
      constructionMethod = readU16BE(b, pos) & 0x0f;
      pos += 2;
    }

    if (pos + 2 + baseOffsetSize + 2 > b.length) {
      invalidMedia("truncated iloc item header");
    }
    const dataRefIndex = readU16BE(b, pos);
    pos += 2;
    const baseOffset = readUIntBE(b, pos, baseOffsetSize);
    pos += baseOffsetSize;
    const extentCount = readU16BE(b, pos);
    pos += 2;

    const extents: ParsedIlocExtent[] = [];
    const extentByteSize = indexSize + offsetSize + lengthSize;
    if (pos + extentCount * extentByteSize > b.length) {
      invalidMedia("truncated iloc extents");
    }

    for (let j = 0; j < extentCount; j++) {
      const extentIndex = readUIntBE(b, pos, indexSize);
      pos += indexSize;
      const extentOffset = readUIntBE(b, pos, offsetSize);
      pos += offsetSize;
      const extentLength = readUIntBE(b, pos, lengthSize);
      pos += lengthSize;
      extents.push({ extentIndex, extentOffset, extentLength });
    }

    items.push({
      itemId,
      constructionMethod,
      dataRefIndex,
      baseOffset,
      extents,
    });
  }

  return {
    version,
    flags,
    offsetSize,
    lengthSize,
    baseOffsetSize,
    indexSize,
    items,
  };
}

function serializeIloc(iloc: ParsedIloc): Uint8Array {
  const idSize = iloc.version === 2 ? 4 : 2;
  const countSize = iloc.version === 2 ? 4 : 2;

  let bodySize = 2 + countSize;
  for (const item of iloc.items) {
    bodySize +=
      idSize +
      (iloc.version === 1 || iloc.version === 2 ? 2 : 0) +
      2 +
      iloc.baseOffsetSize +
      2 +
      item.extents.length *
        (iloc.indexSize + iloc.offsetSize + iloc.lengthSize);
  }

  const body = new Uint8Array(bodySize);
  let pos = 0;
  body[pos++] = ((iloc.offsetSize & 0x0f) << 4) | (iloc.lengthSize & 0x0f);
  body[pos++] =
    ((iloc.baseOffsetSize & 0x0f) << 4) |
    (iloc.version === 1 || iloc.version === 2 ? iloc.indexSize & 0x0f : 0);
  writeUIntBE(body, pos, countSize, iloc.items.length);
  pos += countSize;

  for (const item of iloc.items) {
    writeUIntBE(body, pos, idSize, item.itemId);
    pos += idSize;
    if (iloc.version === 1 || iloc.version === 2) {
      writeUIntBE(body, pos, 2, item.constructionMethod & 0x0f);
      pos += 2;
    }
    writeUIntBE(body, pos, 2, item.dataRefIndex);
    pos += 2;
    writeUIntBE(body, pos, iloc.baseOffsetSize, item.baseOffset);
    pos += iloc.baseOffsetSize;
    writeUIntBE(body, pos, 2, item.extents.length);
    pos += 2;

    for (const ext of item.extents) {
      writeUIntBE(body, pos, iloc.indexSize, ext.extentIndex);
      pos += iloc.indexSize;
      writeUIntBE(body, pos, iloc.offsetSize, ext.extentOffset);
      pos += iloc.offsetSize;
      writeUIntBE(body, pos, iloc.lengthSize, ext.extentLength);
      pos += iloc.lengthSize;
    }
  }

  return makeFullBox("iloc", iloc.version, iloc.flags, body);
}

interface ByteRange {
  start: number;
  end: number;
}

function mergeRanges(ranges: ByteRange[]): ByteRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: ByteRange[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    if (sorted[i].start <= prev.end) {
      prev.end = Math.max(prev.end, sorted[i].end);
    } else {
      merged.push({ ...sorted[i] });
    }
  }
  return merged;
}

function rangesOverlap(a: ByteRange, b: ByteRange): boolean {
  return a.start < b.end && b.start < a.end;
}

function isXmpContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return lower.includes("application/rdf+xml") || lower.includes("xmp");
}

function stripAvif(bytes: Uint8Array): Uint8Array {
  const topBoxes = parseBmffBoxes(bytes, 0, bytes.length);
  const ftyp = topBoxes.find((b) => b.type === "ftyp");
  const metaIndex = topBoxes.findIndex((b) => b.type === "meta");
  const mdatIndex = topBoxes.findIndex((b) => b.type === "mdat");

  if (!ftyp || metaIndex === -1 || mdatIndex === -1) {
    invalidMedia("avif missing required ftyp, meta, or mdat box");
  }

  const metaBox = topBoxes[metaIndex];
  const mdatBox = topBoxes[mdatIndex];
  const metaP = metaBox.headerSize;
  if (metaP + 4 > metaBox.raw.length) {
    invalidMedia("truncated avif meta box");
  }

  const metaVersion = metaBox.raw[metaP];
  const metaFlags =
    ((metaBox.raw[metaP + 1] << 16) |
      (metaBox.raw[metaP + 2] << 8) |
      metaBox.raw[metaP + 3]) >>>
    0;

  const metaChildren = parseBmffBoxes(
    metaBox.raw,
    metaP + 4,
    metaBox.raw.length,
  );
  const iinfBox = metaChildren.find((c) => c.type === "iinf");
  const ilocBox = metaChildren.find((c) => c.type === "iloc");
  const idatBox = metaChildren.find((c) => c.type === "idat");

  if (!iinfBox || !ilocBox) {
    invalidMedia("avif missing required iinf or iloc box");
  }

  const iinf = parseIinf(iinfBox);
  const removedIds = new Set<number>();
  for (const entry of iinf.entries) {
    if (
      entry.itemId >= 0 &&
      (entry.itemType === "Exif" ||
        (entry.itemType === "mime" && isXmpContentType(entry.contentType)))
    ) {
      removedIds.add(entry.itemId);
    }
  }

  if (removedIds.size === 0) {
    // No Exif or XMP items present; return validated boxes byte-for-byte
    return concatBytes(topBoxes.map((b) => b.raw));
  }

  const iloc = parseIloc(ilocBox);
  const keptRanges: ByteRange[] = [];
  const candidateRemovedMdatRanges: ByteRange[] = [];
  const idatZeroRanges: ByteRange[] = [];

  for (const item of iloc.items) {
    const isRemoved = removedIds.has(item.itemId);
    if (item.constructionMethod === 2) {
      invalidMedia("unsupported avif item construction method");
    }

    for (const ext of item.extents) {
      if (ext.extentLength === 0) {
        continue;
      }
      if (item.constructionMethod === 0) {
        const absStart = item.baseOffset + ext.extentOffset;
        const absEnd = absStart + ext.extentLength;
        if (absStart < 0 || absEnd > bytes.length) {
          invalidMedia("avif iloc extent out of bounds");
        }
        if (isRemoved) {
          if (absStart >= mdatBox.payloadStart && absEnd <= mdatBox.end) {
            candidateRemovedMdatRanges.push({ start: absStart, end: absEnd });
          }
        } else {
          keptRanges.push({ start: absStart, end: absEnd });
        }
      } else if (item.constructionMethod === 1 && isRemoved && idatBox) {
        const relStart = item.baseOffset + ext.extentOffset;
        const relEnd = relStart + ext.extentLength;
        if (relStart >= 0 && relEnd <= idatBox.raw.length - idatBox.headerSize) {
          idatZeroRanges.push({ start: relStart, end: relEnd });
        }
      }
    }
  }

  const safeRemovedMdatRanges = mergeRanges(
    candidateRemovedMdatRanges.filter(
      (rem) => !keptRanges.some((kept) => rangesOverlap(rem, kept)),
    ),
  );

  // Filter metadata entries from iinf, iloc, and iref
  const newIinf: ParsedIinf = {
    ...iinf,
    entries: iinf.entries.filter((e) => !removedIds.has(e.itemId)),
  };

  const keptIlocItems = iloc.items.filter((i) => !removedIds.has(i.itemId));

  // Build updated meta child boxes once (with placeholder iloc offsets to learn exact newMetaSize)
  const buildMeta = (ilocToUse: ParsedIloc): Uint8Array => {
    const newChildren: Uint8Array[] = [];
    for (const child of metaChildren) {
      if (child.type === "iinf") {
        newChildren.push(serializeIinf(newIinf));
      } else if (child.type === "iref") {
        const updatedIref = rewriteIref(child, removedIds);
        if (updatedIref) {
          newChildren.push(updatedIref);
        }
      } else if (child.type === "iloc") {
        newChildren.push(serializeIloc(ilocToUse));
      } else if (child.type === "idat" && idatZeroRanges.length > 0) {
        const cloned = new Uint8Array(child.raw);
        for (const r of idatZeroRanges) {
          cloned.fill(0, child.headerSize + r.start, child.headerSize + r.end);
        }
        newChildren.push(cloned);
      } else {
        newChildren.push(child.raw);
      }
    }
    return makeFullBox("meta", metaVersion, metaFlags, concatBytes(newChildren));
  };

  const placeholderIloc: ParsedIloc = {
    ...iloc,
    items: keptIlocItems,
  };
  const tentativeMeta = buildMeta(placeholderIloc);
  const metaSizeDelta = tentativeMeta.length - metaBox.raw.length;

  // Rebuild mdat with non-overlapping metadata byte ranges removed
  const mdatPayloadSlices: Uint8Array[] = [];
  let cursor = mdatBox.payloadStart;
  for (const r of safeRemovedMdatRanges) {
    if (r.start > cursor) {
      mdatPayloadSlices.push(bytes.subarray(cursor, r.start));
    }
    cursor = r.end;
  }
  if (cursor < mdatBox.end) {
    mdatPayloadSlices.push(bytes.subarray(cursor, mdatBox.end));
  }
  const newMdat = makeBmffBox("mdat", concatBytes(mdatPayloadSlices));

  // Recalculate exact file offsets for every surviving construction_method === 0 item
  const metaBeforeMdat = metaIndex < mdatIndex;
  const shiftForAbsOffset = (oldAbs: number): number => {
    let shift = 0;
    if (metaBeforeMdat && oldAbs >= metaBox.end) {
      shift += metaSizeDelta;
    }
    if (oldAbs >= mdatBox.payloadStart && oldAbs <= mdatBox.end) {
      for (const r of safeRemovedMdatRanges) {
        if (r.end <= oldAbs) {
          shift -= r.end - r.start;
        }
      }
    } else if (oldAbs > mdatBox.end) {
      shift += newMdat.length - mdatBox.raw.length;
    }
    return shift;
  };

  const updatedIlocItems: ParsedIlocItem[] = keptIlocItems.map((item) => {
    if (item.constructionMethod !== 0) {
      return item;
    }
    // If baseOffsetSize > 0 and all extents share the same shift relative to baseOffset,
    // adjust per-extent when offsetSize > 0, or adjust baseOffset directly when offsetSize === 0.
    if (iloc.offsetSize === 0) {
      const firstShift =
        item.extents.length > 0 ? shiftForAbsOffset(item.baseOffset) : 0;
      return {
        ...item,
        baseOffset: item.baseOffset + firstShift,
      };
    }

    const newExtents = item.extents.map((ext) => {
      const oldAbs = item.baseOffset + ext.extentOffset;
      const newAbs = oldAbs + shiftForAbsOffset(oldAbs);
      return {
        ...ext,
        extentOffset: newAbs,
      };
    });

    return {
      ...item,
      baseOffset: 0,
      extents: newExtents,
    };
  });

  const finalMeta = buildMeta({
    ...iloc,
    items: updatedIlocItems,
  });

  const finalTopBoxes: Uint8Array[] = [];
  for (let i = 0; i < topBoxes.length; i++) {
    if (i === metaIndex) {
      finalTopBoxes.push(finalMeta);
    } else if (i === mdatIndex) {
      finalTopBoxes.push(newMdat);
    } else {
      finalTopBoxes.push(topBoxes[i].raw);
    }
  }

  return concatBytes(finalTopBoxes);
}

export function stripImageMetadata(input: Uint8Array): StripResult {
  if (input.length === 0) {
    throw new ImageValidationError(400, "empty_body", "image body is empty");
  }
  if (input.length > MAX_UPLOAD_BYTES) {
    throw new ImageValidationError(
      413,
      "payload_too_large",
      `image exceeds ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB limit`,
    );
  }

  const format = detectImageFormat(input);
  if (!format) {
    invalidMedia("unsupported file type; allowed: png, jpeg, webp, gif, avif");
  }

  let data: Uint8Array;
  switch (format) {
    case "jpeg":
      data = stripJpeg(input);
      break;
    case "png":
      data = stripPng(input);
      break;
    case "webp":
      data = stripWebp(input);
      break;
    case "gif":
      data = stripGif(input);
      break;
    case "avif":
      data = stripAvif(input);
      break;
  }

  return {
    data,
    format,
    mime: FORMAT_TO_MIME[format],
  };
}
