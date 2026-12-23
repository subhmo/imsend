import { describe, expect, it } from "vitest";
import {
  BUCKET_MS,
  CLEANUP_LOOKBACK_BUCKETS,
  ID_PATTERN,
  TTL_MS,
  bucketToHex,
  cleanupExpiredBuckets,
  computeExpiryStatus,
  generateObjectTarget,
  getExpiredBucketPrefixes,
  parsePublicId,
  type R2BucketCleanupLike,
} from "@/lib/storage";

describe("storage", () => {
  it("generates strictly 22 lowercase hex char ids with exact 24h ttl", () => {
    const nowMs = 1_798_000_000_000;
    const target = generateObjectTarget(nowMs, "0123456789abcdef");

    expect(target.id).toMatch(ID_PATTERN);
    expect(target.id).toHaveLength(22);
    expect(target.expMs).toBe(nowMs + TTL_MS);
    expect(target.expiresAt).toBe(new Date(nowMs + TTL_MS).toISOString());

    const expectedBucket = Math.floor((nowMs + TTL_MS) / BUCKET_MS)
      .toString(16)
      .padStart(6, "0");
    expect(target.bucketHex).toBe(expectedBucket);
    expect(target.randHex).toBe("0123456789abcdef");
    expect(target.key).toBe(`${expectedBucket}/0123456789abcdef`);
  });

  it("generates unique cryptographically random ids by default", () => {
    const nowMs = Date.now();
    const a = generateObjectTarget(nowMs);
    const b = generateObjectTarget(nowMs);
    expect(a.id).toMatch(ID_PATTERN);
    expect(b.id).toMatch(ID_PATTERN);
    expect(a.id).not.toBe(b.id);
  });

  it("validates public ids strictly", () => {
    const valid = "2db9eca1b2c3d4e5f67890";
    expect(parsePublicId(valid)).toEqual({
      bucketHex: "2db9ec",
      randHex: "a1b2c3d4e5f67890",
      key: "2db9ec/a1b2c3d4e5f67890",
    });

    const invalid = [
      "",
      "2DB9ECA1B2C3D4E5F67890", // uppercase
      "2db9eca1b2c3d4e5f6789", // too short
      "2db9eca1b2c3d4e5f678900", // too long
      "2db9eca1b2c3d4e5f6789g", // non-hex
      "../2db9ec/a1b2c3d4e5", // traversal
      "2db9ec/a1b2c3d4e5f6789", // slash
    ];
    for (const id of invalid) {
      expect(parsePublicId(id)).toBeNull();
    }
  });

  it("computes expiry status accurately on exact boundaries", () => {
    const expMs = 1_800_000_000_000;
    const expStr = String(expMs);

    expect(computeExpiryStatus(expStr, expMs - 10_000)).toEqual({
      valid: true,
      expMs,
      remainingSec: 10,
      expired: false,
    });
    expect(computeExpiryStatus(expStr, expMs - 1_000)).toEqual({
      valid: true,
      expMs,
      remainingSec: 1,
      expired: false,
    });
    expect(computeExpiryStatus(expStr, expMs - 1).expired).toBe(true);
    expect(computeExpiryStatus(expStr, expMs).expired).toBe(true);
    expect(computeExpiryStatus(expStr, expMs + 1).expired).toBe(true);

    expect(computeExpiryStatus(undefined, expMs).valid).toBe(false);
    expect(computeExpiryStatus("", expMs).valid).toBe(false);
    expect(computeExpiryStatus("not-a-number", expMs).valid).toBe(false);
    expect(computeExpiryStatus("0", expMs).valid).toBe(false);
  });

  it("returns 12 expired lookback prefixes excluding the active bucket", () => {
    const currentBucket = 0x2e0010;
    const nowMs = currentBucket * BUCKET_MS + 123_456;
    const prefixes = getExpiredBucketPrefixes(nowMs);

    expect(prefixes).toHaveLength(CLEANUP_LOOKBACK_BUCKETS);
    expect(prefixes[0]).toBe(`${bucketToHex(currentBucket - 1)}/`);
    expect(prefixes[prefixes.length - 1]).toBe(
      `${bucketToHex(currentBucket - CLEANUP_LOOKBACK_BUCKETS)}/`,
    );
    expect(prefixes).not.toContain(`${bucketToHex(currentBucket)}/`);
  });

  it("paginates and batch-deletes up to 1000 keys per r2 delete call", async () => {
    const currentBucket = 0x2e0020;
    const nowMs = currentBucket * BUCKET_MS;
    const firstPrefix = `${bucketToHex(currentBucket - 1)}/`;

    const keysPage1 = Array.from({ length: 1200 }, (_, i) => `${firstPrefix}a${i}`);
    const keysPage2 = [`${firstPrefix}b0`, `${firstPrefix}b1`];

    const deleteBatches: number[] = [];
    const mockBucket: R2BucketCleanupLike = {
      async list({ prefix, cursor }) {
        if (prefix !== firstPrefix) {
          return { objects: [], truncated: false };
        }
        if (!cursor) {
          return {
            objects: keysPage1.map((key) => ({ key })),
            truncated: true,
            cursor: "page-2",
          };
        }
        return {
          objects: keysPage2.map((key) => ({ key })),
          truncated: false,
        };
      },
      async delete(keys) {
        const count = Array.isArray(keys) ? keys.length : 1;
        deleteBatches.push(count);
      },
    };

    const summary = await cleanupExpiredBuckets(mockBucket, nowMs);
    expect(summary.prefixesScanned).toBe(12);
    expect(summary.deleted).toBe(1202);
    expect(deleteBatches).toEqual([1000, 200, 2]);
  });
});
