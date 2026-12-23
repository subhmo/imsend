import { describe, expect, it } from "vitest";
import {
  ImageValidationError,
  MAX_UPLOAD_BYTES,
  detectImageFormat,
  readStreamWithLimit,
  stripImageMetadata,
} from "@/lib/image-strip";

const encoder = new TextEncoder();
const decoder = new TextDecoder("ascii");

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function u16be(n: number): Uint8Array {
  return new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
}

function u32be(n: number): Uint8Array {
  return new Uint8Array([
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ]);
}

function u32le(n: number): Uint8Array {
  return new Uint8Array([
    n & 0xff,
    (n >>> 8) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 24) & 0xff,
  ]);
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0) return true;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

// --- CRC32 helper for PNG fixture building ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = encoder.encode(type);
  const typeAndData = concat(typeBytes, data);
  return concat(u32be(data.length), typeAndData, u32be(crc32(typeAndData)));
}

function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  return concat(new Uint8Array([0xff, marker]), u16be(payload.length + 2), payload);
}

function webpChunk(fourcc: string, payload: Uint8Array): Uint8Array {
  const pad = (payload.length & 1) === 1 ? new Uint8Array([0]) : new Uint8Array(0);
  return concat(encoder.encode(fourcc), u32le(payload.length), payload, pad);
}

function bmffBox(type: string, payload: Uint8Array): Uint8Array {
  return concat(u32be(8 + payload.length), encoder.encode(type), payload);
}

function fullBox(
  type: string,
  version: number,
  flags: number,
  body: Uint8Array,
): Uint8Array {
  return bmffBox(
    type,
    concat(
      new Uint8Array([
        version & 0xff,
        (flags >>> 16) & 0xff,
        (flags >>> 8) & 0xff,
        flags & 0xff,
      ]),
      body,
    ),
  );
}

function buildAvifFixture(options: {
  includeExif?: boolean;
  includeXmp?: boolean;
}) {
  const ftyp = bmffBox(
    "ftyp",
    concat(encoder.encode("avif"), u32be(0), encoder.encode("avifmif1miaf")),
  );
  const imagePayload = encoder.encode("PRIMARY_AV1_FRAME_BYTES_1234567890");
  const exifPayload = encoder.encode("Exif\0\0GPS_SECRET_LAT_LON");
  const xmpPayload = encoder.encode("<x:xmpmeta>SECRET_AUTHOR</x:xmpmeta>");

  const hdlr = fullBox(
    "hdlr",
    0,
    0,
    concat(
      u32be(0),
      encoder.encode("pict"),
      new Uint8Array(12),
      encoder.encode("lib\0"),
    ),
  );
  const pitm = fullBox("pitm", 0, 0, new Uint8Array([0x00, 0x01]));

  const infeBoxes: Uint8Array[] = [
    fullBox(
      "infe",
      2,
      0,
      concat(
        u16be(1),
        u16be(0),
        encoder.encode("av01"),
        encoder.encode("Color\0"),
      ),
    ),
  ];

  if (options.includeExif) {
    infeBoxes.push(
      fullBox(
        "infe",
        2,
        0,
        concat(
          u16be(2),
          u16be(0),
          encoder.encode("Exif"),
          encoder.encode("Exif\0"),
        ),
      ),
    );
  }
  if (options.includeXmp) {
    infeBoxes.push(
      fullBox(
        "infe",
        2,
        0,
        concat(
          u16be(3),
          u16be(0),
          encoder.encode("mime"),
          encoder.encode("XMP\0"),
          encoder.encode("application/rdf+xml\0"),
        ),
      ),
    );
  }

  const iinf = fullBox(
    "iinf",
    0,
    0,
    concat(u16be(infeBoxes.length), ...infeBoxes),
  );

  const irefChildren: Uint8Array[] = [];
  if (options.includeExif) {
    irefChildren.push(
      bmffBox("cdsc", concat(u16be(2), u16be(1), u16be(1))),
    );
  }
  if (options.includeXmp) {
    irefChildren.push(
      bmffBox("cdsc", concat(u16be(3), u16be(1), u16be(1))),
    );
  }
  const iref =
    irefChildren.length > 0 ? fullBox("iref", 0, 0, concat(...irefChildren)) : null;

  const makeIloc = (offsets: Array<{ id: number; offset: number; len: number }>) => {
    const entries = offsets.map((e) =>
      concat(
        u16be(e.id),
        u16be(0), // data_ref_index
        u16be(1), // extent_count
        u32be(e.offset),
        u32be(e.len),
      ),
    );
    return fullBox(
      "iloc",
      0,
      0,
      concat(new Uint8Array([0x44, 0x00]), u16be(entries.length), ...entries),
    );
  };

  // Build mdat layout: [exif?][image][xmp?] so we test shifting both before and after image!
  const mdatParts: Uint8Array[] = [];
  let exifRel = 0;
  if (options.includeExif) {
    exifRel = 0;
    mdatParts.push(exifPayload);
  }
  const imageRel = mdatParts.reduce((s, p) => s + p.length, 0);
  mdatParts.push(imagePayload);
  let xmpRel = 0;
  if (options.includeXmp) {
    xmpRel = mdatParts.reduce((s, p) => s + p.length, 0);
    mdatParts.push(xmpPayload);
  }
  const mdat = bmffBox("mdat", concat(...mdatParts));

  const dummyItems = [{ id: 1, offset: 0, len: imagePayload.length }];
  if (options.includeExif) {
    dummyItems.push({ id: 2, offset: 0, len: exifPayload.length });
  }
  if (options.includeXmp) {
    dummyItems.push({ id: 3, offset: 0, len: xmpPayload.length });
  }

  const metaParts = (ilocBox: Uint8Array) =>
    iref ? [hdlr, pitm, iinf, iref, ilocBox] : [hdlr, pitm, iinf, ilocBox];

  const metaSize = fullBox("meta", 0, 0, concat(...metaParts(makeIloc(dummyItems)))).length;
  const mdatDataStart = ftyp.length + metaSize + 8;

  const realItems = [
    { id: 1, offset: mdatDataStart + imageRel, len: imagePayload.length },
  ];
  if (options.includeExif) {
    realItems.push({ id: 2, offset: mdatDataStart + exifRel, len: exifPayload.length });
  }
  if (options.includeXmp) {
    realItems.push({ id: 3, offset: mdatDataStart + xmpRel, len: xmpPayload.length });
  }

  const meta = fullBox("meta", 0, 0, concat(...metaParts(makeIloc(realItems))));
  return {
    file: concat(ftyp, meta, mdat),
    imagePayload,
    exifPayload,
    xmpPayload,
  };
}

function readAvifItem1Bytes(avif: Uint8Array): Uint8Array {
  const view = new DataView(avif.buffer, avif.byteOffset, avif.byteLength);
  let pos = 0;
  while (pos + 8 <= avif.length) {
    const size = view.getUint32(pos);
    const type = decoder.decode(avif.subarray(pos + 4, pos + 8));
    if (type === "meta") {
      let cpos = pos + 12; // skip meta fullbox header
      const metaEnd = pos + size;
      while (cpos + 8 <= metaEnd) {
        const csize = view.getUint32(cpos);
        const ctype = decoder.decode(avif.subarray(cpos + 4, cpos + 8));
        if (ctype === "iloc") {
          const itemCount = view.getUint16(cpos + 14);
          let ipos = cpos + 16;
          for (let i = 0; i < itemCount; i++) {
            const id = view.getUint16(ipos);
            const extCount = view.getUint16(ipos + 4);
            const offset = view.getUint32(ipos + 6);
            const len = view.getUint32(ipos + 10);
            if (id === 1) {
              expect(extCount).toBe(1);
              return avif.subarray(offset, offset + len);
            }
            ipos += 6 + extCount * 8;
          }
        }
        cpos += csize;
      }
    }
    pos += size;
  }
  throw new Error("item 1 not found in avif");
}

describe("image-strip", () => {
  it("strips jpeg exif, iptc, xmp, non-adobe app14, and comments while preserving icc and scan data", () => {
    const soi = new Uint8Array([0xff, 0xd8]);
    const app0 = jpegSegment(
      0xe0,
      concat(encoder.encode("JFIF\0"), new Uint8Array([1, 2, 0, 0, 1, 0, 1, 0, 0])),
    );
    const exif = jpegSegment(0xe1, encoder.encode("Exif\0\0GPS_SECRET_COORDS"));
    const icc = jpegSegment(
      0xe2,
      concat(encoder.encode("ICC_PROFILE\0"), new Uint8Array([1, 1, 0xaa, 0xbb])),
    );
    const nonIccApp2 = jpegSegment(0xe2, encoder.encode("MPF\0SECRET_THUMB"));
    const iptc = jpegSegment(0xed, encoder.encode("Photoshop 3.0\0IPTC_AUTHOR"));
    const app14Text = jpegSegment(0xee, encoder.encode("NON_ESSENTIAL_APP14_TEXT"));
    const adobeApp14 = jpegSegment(
      0xee,
      concat(encoder.encode("Adobe"), new Uint8Array([0, 100, 0, 0, 0, 0, 1])),
    );
    const com = jpegSegment(0xfe, encoder.encode("CREATOR=SECRET_CAMERA"));
    const dqt = jpegSegment(0xdb, new Uint8Array(65).fill(0x10));
    const sof0 = jpegSegment(
      0xc0,
      new Uint8Array([8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    );
    const sosPayload = new Uint8Array([1, 1, 0, 0, 63, 0]);
    const scanData = new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56, 0x78]);
    const eoi = new Uint8Array([0xff, 0xd9]);
    const trailing = encoder.encode("TRAILING_JUNK");

    const input = concat(
      soi,
      app0,
      exif,
      icc,
      nonIccApp2,
      iptc,
      app14Text,
      adobeApp14,
      com,
      dqt,
      sof0,
      jpegSegment(0xda, sosPayload),
      scanData,
      eoi,
      trailing,
    );

    const result = stripImageMetadata(input);
    expect(result.format).toBe("jpeg");
    expect(result.mime).toBe("image/jpeg");

    // Stripped segments gone
    expect(containsBytes(result.data, encoder.encode("GPS_SECRET_COORDS"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("IPTC_AUTHOR"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("SECRET_CAMERA"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("SECRET_THUMB"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("NON_ESSENTIAL_APP14_TEXT"))).toBe(false);
    expect(containsBytes(result.data, trailing)).toBe(false);

    // Essential segments & scan bytes preserved byte-for-byte
    expect(containsBytes(result.data, app0)).toBe(true);
    expect(containsBytes(result.data, icc)).toBe(true);
    expect(containsBytes(result.data, adobeApp14)).toBe(true);
    expect(containsBytes(result.data, dqt)).toBe(true);
    expect(containsBytes(result.data, sof0)).toBe(true);
    expect(containsBytes(result.data, concat(scanData, eoi))).toBe(true);
    expect(result.data.subarray(result.data.length - 2)).toEqual(eoi);
  });

  it("strips png metadata chunks while preserving critical and color profile chunks", () => {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = pngChunk(
      "IHDR",
      concat(u32be(1), u32be(1), new Uint8Array([8, 2, 0, 0, 0])),
    );
    const srgb = pngChunk("sRGB", new Uint8Array([0]));
    const iccp = pngChunk("iCCP", encoder.encode("DisplayP3\0\0x\x9c\x01"));
    const text = pngChunk("tEXt", encoder.encode("Author\0SecretUser"));
    const ztxt = pngChunk("zTXt", encoder.encode("Comment\0\0x\x9c"));
    const itxt = pngChunk("iTXt", encoder.encode("XML:com.adobe.xmp\0\0\0\0\0secret"));
    const exif = pngChunk("eXIf", encoder.encode("MM\0*EXIF_SECRET"));
    const time = pngChunk("tIME", new Uint8Array([0x07, 0xea, 12, 23, 18, 0, 0]));
    const phys = pngChunk("pHYs", new Uint8Array([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]));
    const idat = pngChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
    const iend = pngChunk("IEND", new Uint8Array(0));
    const trailing = encoder.encode("APPENDED");

    const input = concat(sig, ihdr, srgb, iccp, text, ztxt, itxt, exif, time, phys, idat, iend, trailing);
    const result = stripImageMetadata(input);

    expect(result.format).toBe("png");
    expect(result.mime).toBe("image/png");

    expect(containsBytes(result.data, encoder.encode("SecretUser"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("EXIF_SECRET"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("tEXt"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("zTXt"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("iTXt"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("eXIf"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("tIME"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("pHYs"))).toBe(false);
    expect(containsBytes(result.data, trailing)).toBe(false);

    expect(containsBytes(result.data, ihdr)).toBe(true);
    expect(containsBytes(result.data, srgb)).toBe(true);
    expect(containsBytes(result.data, iccp)).toBe(true);
    expect(containsBytes(result.data, idat)).toBe(true);
    expect(containsBytes(result.data, iend)).toBe(true);
  });

  it("rejects png with bad chunk crc", () => {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = pngChunk(
      "IHDR",
      concat(u32be(1), u32be(1), new Uint8Array([8, 2, 0, 0, 0])),
    );
    const idat = pngChunk("IDAT", new Uint8Array([1, 2, 3, 4]));
    idat[idat.length - 1] ^= 0xff; // corrupt CRC
    const iend = pngChunk("IEND", new Uint8Array(0));

    expect(() => stripImageMetadata(concat(sig, ihdr, idat, iend))).toThrowError(
      ImageValidationError,
    );
  });

  it("strips webp exif and xmp, clears vp8x flags, preserves iccp and updates riff size", () => {
    const vp8xPayload = new Uint8Array([
      0x20 | 0x08 | 0x04, // ICCP + EXIF + XMP bits set
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    const iccpPayload = encoder.encode("ICC_DATA");
    const vp8lPayload = new Uint8Array([0x2f, 0x00, 0x00, 0x00, 0x00]); // odd length!
    const exifPayload = encoder.encode("EXIF_SECRET_LOCATION");
    const xmpPayload = encoder.encode("<x:xmpmeta>XMP_SECRET</x:xmpmeta>");

    const body = concat(
      encoder.encode("WEBP"),
      webpChunk("VP8X", vp8xPayload),
      webpChunk("ICCP", iccpPayload),
      webpChunk("VP8L", vp8lPayload),
      webpChunk("EXIF", exifPayload),
      webpChunk("XMP ", xmpPayload),
    );
    const input = concat(encoder.encode("RIFF"), u32le(body.length), body);

    const result = stripImageMetadata(input);
    expect(result.format).toBe("webp");
    expect(result.mime).toBe("image/webp");

    // RIFF size updated to match exact output length - 8
    const outView = new DataView(result.data.buffer, result.data.byteOffset, result.data.byteLength);
    expect(outView.getUint32(4, true)).toBe(result.data.length - 8);

    // VP8X flags: EXIF (0x08) & XMP (0x04) cleared, ICCP (0x20) preserved
    const vp8xFlags = result.data[20];
    expect(vp8xFlags & 0x08).toBe(0);
    expect(vp8xFlags & 0x04).toBe(0);
    expect(vp8xFlags & 0x20).toBe(0x20);

    // Metadata removed, ICCP & VP8L preserved byte-for-byte
    expect(containsBytes(result.data, exifPayload)).toBe(false);
    expect(containsBytes(result.data, xmpPayload)).toBe(false);
    expect(containsBytes(result.data, iccpPayload)).toBe(true);
    expect(containsBytes(result.data, vp8lPayload)).toBe(true);
  });

  it("clears vp8x iccp bit when no iccp chunk exists", () => {
    const vp8xPayload = new Uint8Array([0x20 | 0x08, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const vp8Payload = new Uint8Array([0x9d, 0x01, 0x2a, 0x01, 0x00, 0x01, 0x00]);
    const body = concat(
      encoder.encode("WEBP"),
      webpChunk("VP8X", vp8xPayload),
      webpChunk("VP8 ", vp8Payload),
      webpChunk("EXIF", encoder.encode("SECRET")),
    );
    const input = concat(encoder.encode("RIFF"), u32le(body.length), body);
    const result = stripImageMetadata(input);
    expect(result.data[20] & 0x28).toBe(0);
  });

  it("strips gif comments and non-looping app extensions while keeping netscape2.0 and frames", () => {
    const header = concat(
      encoder.encode("GIF89a"),
      new Uint8Array([1, 0, 1, 0, 0x80, 0, 0]), // 2-color GCT (6 bytes)
      new Uint8Array([0, 0, 0, 255, 255, 255]),
    );
    const netscape = concat(
      new Uint8Array([0x21, 0xff, 0x0b]),
      encoder.encode("NETSCAPE2.0"),
      new Uint8Array([0x03, 0x01, 0x00, 0x00, 0x00]),
    );
    const xmpApp = concat(
      new Uint8Array([0x21, 0xff, 0x0b]),
      encoder.encode("XMP DataXMP"),
      new Uint8Array([0x0a]),
      encoder.encode("XMP_SECRET"),
      new Uint8Array([0x00]),
    );
    const gce = new Uint8Array([0x21, 0xf9, 0x04, 0x04, 0x0a, 0x00, 0x00, 0x00]);
    const commentPayload = encoder.encode("SECRET_COMMENT");
    const comment = concat(
      new Uint8Array([0x21, 0xfe, commentPayload.length]),
      commentPayload,
      new Uint8Array([0x00]),
    );
    const image = new Uint8Array([
      0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, // image descriptor
      0x02, // LZW min code size
      0x02, 0x44, 0x01, // sub-block
      0x00, // terminator
    ]);
    const trailer = new Uint8Array([0x3b]);
    const trailing = encoder.encode("EXTRA");

    const input = concat(header, netscape, xmpApp, gce, comment, image, trailer, trailing);
    const result = stripImageMetadata(input);

    expect(result.format).toBe("gif");
    expect(result.mime).toBe("image/gif");
    expect(containsBytes(result.data, commentPayload)).toBe(false);
    expect(containsBytes(result.data, encoder.encode("XMP_SECRET"))).toBe(false);
    expect(containsBytes(result.data, trailing)).toBe(false);

    expect(containsBytes(result.data, netscape)).toBe(true);
    expect(containsBytes(result.data, gce)).toBe(true);
    expect(containsBytes(result.data, image)).toBe(true);
    expect(result.data[result.data.length - 1]).toBe(0x3b);
  });

  it("strips avif exif and xmp items and accurately recalculates iloc offsets", () => {
    const fixture = buildAvifFixture({ includeExif: true, includeXmp: true });
    const result = stripImageMetadata(fixture.file);

    expect(result.format).toBe("avif");
    expect(result.mime).toBe("image/avif");
    expect(containsBytes(result.data, fixture.exifPayload)).toBe(false);
    expect(containsBytes(result.data, fixture.xmpPayload)).toBe(false);
    expect(containsBytes(result.data, encoder.encode("Exif"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("application/rdf+xml"))).toBe(false);
    expect(containsBytes(result.data, encoder.encode("cdsc"))).toBe(false);

    // Verify item 1's recalculated iloc offset points to exact original image bytes
    const extracted = readAvifItem1Bytes(result.data);
    expect(extracted).toEqual(fixture.imagePayload);
  });

  it("passes clean avif without metadata items unchanged", () => {
    const fixture = buildAvifFixture({ includeExif: false, includeXmp: false });
    const result = stripImageMetadata(fixture.file);
    expect(result.format).toBe("avif");
    expect(result.data).toEqual(fixture.file);
  });

  it("strictly rejects svg, disguised html, xml, pdf, scripts, and corrupt files", () => {
    const samples = [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      "<!doctype html><html><body>fake jpeg</body></html>",
      '<?xml version="1.0"?><root/>',
      "%PDF-1.7\n1 0 obj",
      "#!/bin/sh\necho hi",
      "not an image at all",
    ];

    for (const sample of samples) {
      const bytes = encoder.encode(sample);
      expect(detectImageFormat(bytes)).toBeNull();
      expect(() => stripImageMetadata(bytes)).toThrowError(ImageValidationError);
      try {
        stripImageMetadata(bytes);
      } catch (err) {
        expect((err as ImageValidationError).status).toBe(415);
      }
    }

    // Truncated JPEG
    try {
      stripImageMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as ImageValidationError).status).toBe(415);
    }

    // Empty body
    try {
      stripImageMetadata(new Uint8Array(0));
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as ImageValidationError).status).toBe(400);
    }

    // Oversized body
    try {
      stripImageMetadata(new Uint8Array(MAX_UPLOAD_BYTES + 1));
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as ImageValidationError).status).toBe(413);
    }
  });

  it("aborts bounded stream read when exceeding max bytes", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        cancelled = true;
      },
    });

    await expect(readStreamWithLimit(stream, 2048)).rejects.toMatchObject({
      status: 413,
    });
    expect(cancelled).toBe(true);
  });
});
