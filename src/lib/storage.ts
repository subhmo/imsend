export const TTL_MS = 86_400_000;
export const BUCKET_MS = 600_000;
export const CLEANUP_LOOKBACK_BUCKETS = 12;
export const DELETE_BATCH_SIZE = 1000;
export const ID_PATTERN = /^[0-9a-f]{22}$/;

export interface ObjectTarget {
  id: string;
  key: string;
  bucketHex: string;
  randHex: string;
  expMs: number;
  expiresAt: string;
}

export interface ParsedPublicId {
  bucketHex: string;
  randHex: string;
  key: string;
}

export interface ExpiryStatus {
  valid: boolean;
  expMs: number;
  remainingSec: number;
  expired: boolean;
}

export interface R2ListObjectLike {
  key: string;
}

export interface R2ListResultLike {
  objects: R2ListObjectLike[];
  truncated: boolean;
  cursor?: string;
}

export interface R2BucketCleanupLike {
  list(options: { prefix: string; cursor?: string }): Promise<R2ListResultLike>;
  delete(keys: string | string[]): Promise<void>;
}

export function bucketToHex(bucket: number): string {
  if (!Number.isInteger(bucket) || bucket < 0) {
    throw new RangeError("bucket index must be a non-negative integer");
  }
  return bucket.toString(16).padStart(6, "0");
}

function randomHexBytes(byteCount: number): string {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    out += buf[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function generateObjectTarget(
  nowMs: number = Date.now(),
  randHexOverride?: string,
): ObjectTarget {
  const expMs = nowMs + TTL_MS;
  const bucket = Math.floor(expMs / BUCKET_MS);
  const bucketHex = bucketToHex(bucket);
  const randHex = randHexOverride ?? randomHexBytes(8);

  if (!/^[0-9a-f]{16}$/.test(randHex)) {
    throw new RangeError("random hex segment must be 16 lowercase hex chars");
  }

  return {
    id: `${bucketHex}${randHex}`,
    key: `${bucketHex}/${randHex}`,
    bucketHex,
    randHex,
    expMs,
    expiresAt: new Date(expMs).toISOString(),
  };
}

export function parsePublicId(id: string): ParsedPublicId | null {
  if (!ID_PATTERN.test(id)) {
    return null;
  }
  const bucketHex = id.slice(0, 6);
  const randHex = id.slice(6);
  return {
    bucketHex,
    randHex,
    key: `${bucketHex}/${randHex}`,
  };
}

export function computeExpiryStatus(
  expMeta: string | undefined,
  nowMs: number = Date.now(),
): ExpiryStatus {
  if (expMeta === undefined || expMeta.trim() === "") {
    return { valid: false, expMs: NaN, remainingSec: 0, expired: true };
  }
  const expMs = Number(expMeta);
  if (!Number.isFinite(expMs) || expMs <= 0) {
    return { valid: false, expMs: NaN, remainingSec: 0, expired: true };
  }
  const remainingSec = Math.floor((expMs - nowMs) / 1000);
  return {
    valid: true,
    expMs,
    remainingSec,
    expired: remainingSec <= 0,
  };
}

export function getExpiredBucketPrefixes(
  nowMs: number = Date.now(),
  lookbackBuckets: number = CLEANUP_LOOKBACK_BUCKETS,
): string[] {
  const currentBucket = Math.floor(nowMs / BUCKET_MS);
  const prefixes: string[] = [];
  for (let offset = 1; offset <= lookbackBuckets; offset++) {
    const bucket = currentBucket - offset;
    if (bucket < 0) {
      break;
    }
    prefixes.push(`${bucketToHex(bucket)}/`);
  }
  return prefixes;
}

export async function cleanupExpiredBuckets(
  bucket: R2BucketCleanupLike,
  nowMs: number = Date.now(),
  lookbackBuckets: number = CLEANUP_LOOKBACK_BUCKETS,
): Promise<{ prefixesScanned: number; deleted: number }> {
  const prefixes = getExpiredBucketPrefixes(nowMs, lookbackBuckets);
  let deleted = 0;

  for (const prefix of prefixes) {
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix, cursor });
      const keys = page.objects.map((obj) => obj.key);

      for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
        const chunk = keys.slice(i, i + DELETE_BATCH_SIZE);
        if (chunk.length > 0) {
          await bucket.delete(chunk);
          deleted += chunk.length;
        }
      }

      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }

  return {
    prefixesScanned: prefixes.length,
    deleted,
  };
}
