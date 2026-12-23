import type { R2BucketCleanupLike, R2ListResultLike } from "@/lib/storage";

export interface ImageObjectHead {
  size: number;
  contentType: string;
  exp?: string;
}

export interface ImageObjectBody extends ImageObjectHead {
  body: ReadableStream<Uint8Array> | null;
}

export interface ImageStore extends R2BucketCleanupLike {
  mode: "r2-binding" | "r2-s3";
  put(
    key: string,
    data: Uint8Array,
    options: { contentType: string; exp: string },
  ): Promise<void>;
  get(key: string): Promise<ImageObjectBody | null>;
  head(key: string): Promise<ImageObjectHead | null>;
}

export interface ImageStoreEnv {
  BUCKET: R2Bucket;
  CLOUDFLARE_ACCOUNT_ID?: string;
  R2_ENDPOINT?: string;
  R2_BUCKET_NAME?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
}

interface S3Config {
  endpointUrl: URL;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const textEncoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const input =
    typeof data === "string" ? textEncoder.encode(data) : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return toHex(digest);
}

async function hmacSha256(
  key: Uint8Array | string,
  data: string,
): Promise<Uint8Array> {
  const rawKey =
    typeof key === "string" ? textEncoder.encode(key) : new Uint8Array(key);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    textEncoder.encode(data),
  );
  return new Uint8Array(sig);
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function buildCanonicalQuery(params: Record<string, string | undefined>): string {
  const entries = Object.entries(params)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([ka, va], [kb, vb]) =>
      ka === kb ? (va < vb ? -1 : va > vb ? 1 : 0) : ka < kb ? -1 : 1,
    );
  return entries.map(([k, v]) => `${k}=${v}`).join("&");
}

function encodeObjectPath(bucket: string, key?: string): string {
  const base = `/${encodeRfc3986(bucket)}`;
  if (!key) return base;
  return `${base}/${key.split("/").map(encodeRfc3986).join("/")}`;
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

async function signedS3Fetch(
  config: S3Config,
  options: {
    method: "GET" | "HEAD" | "PUT" | "DELETE" | "POST";
    key?: string;
    query?: Record<string, string | undefined>;
    headers?: Record<string, string>;
    body?: Uint8Array;
  },
): Promise<Response> {
  const { amzDate, dateStamp } = formatAmzDate(new Date());
  const region = "auto";
  const service = "s3";
  const host = config.endpointUrl.host;
  const canonicalUri = encodeObjectPath(config.bucket, options.key);
  const canonicalQuery = buildCanonicalQuery(options.query ?? {});
  const payloadHash =
    options.method === "PUT"
      ? "UNSIGNED-PAYLOAD"
      : await sha256Hex(options.body ?? "");

  const headerMap = new Map<string, string>();
  headerMap.set("host", host);
  headerMap.set("x-amz-content-sha256", payloadHash);
  headerMap.set("x-amz-date", amzDate);

  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      headerMap.set(k.toLowerCase().trim(), v.trim());
    }
  }

  const sortedHeaderKeys = [...headerMap.keys()].sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${headerMap.get(k)}\n`)
    .join("");
  const signedHeaders = sortedHeaderKeys.join(";");

  const canonicalRequest = [
    options.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(
    (await hmacSha256(kSigning, stringToSign)).buffer as ArrayBuffer,
  );

  const authHeader = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders = new Headers();
  fetchHeaders.set("x-amz-date", amzDate);
  fetchHeaders.set("x-amz-content-sha256", payloadHash);
  fetchHeaders.set("Authorization", authHeader);
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      fetchHeaders.set(k, v);
    }
  }

  const url = `${config.endpointUrl.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return fetch(url, {
    method: options.method,
    headers: fetchHeaders,
    body: options.body ? (options.body as BodyInit) : undefined,
  });
}

function resolveS3Config(env: ImageStoreEnv): S3Config | null {
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = env.R2_BUCKET_NAME?.trim();
  const rawEndpoint =
    env.R2_ENDPOINT?.trim() ||
    (env.CLOUDFLARE_ACCOUNT_ID?.trim()
      ? `https://${env.CLOUDFLARE_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`
      : "");

  if (!accessKeyId || !secretAccessKey || !bucket || !rawEndpoint) {
    return null;
  }

  return {
    endpointUrl: new URL(rawEndpoint),
    bucket,
    accessKeyId,
    secretAccessKey,
  };
}

function createS3ImageStore(config: S3Config): ImageStore {
  return {
    mode: "r2-s3",

    async put(key, data, options) {
      const res = await signedS3Fetch(config, {
        method: "PUT",
        key,
        headers: {
          "Content-Type": options.contentType,
          "x-amz-meta-exp": options.exp,
        },
        body: data,
      });
      if (!res.ok) {
        throw new Error(`r2 put failed (${res.status})`);
      }
    },

    async get(key) {
      const res = await signedS3Fetch(config, { method: "GET", key });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`r2 get failed (${res.status})`);
      }
      const size = Number(res.headers.get("content-length") ?? "0");
      return {
        body: res.body,
        size: Number.isFinite(size) ? size : 0,
        contentType: res.headers.get("content-type") ?? "application/octet-stream",
        exp: res.headers.get("x-amz-meta-exp") ?? undefined,
      };
    },

    async head(key) {
      const res = await signedS3Fetch(config, { method: "HEAD", key });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`r2 head failed (${res.status})`);
      }
      const size = Number(res.headers.get("content-length") ?? "0");
      return {
        size: Number.isFinite(size) ? size : 0,
        contentType: res.headers.get("content-type") ?? "application/octet-stream",
        exp: res.headers.get("x-amz-meta-exp") ?? undefined,
      };
    },

    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      if (list.length === 0) return;

      if (list.length === 1) {
        const res = await signedS3Fetch(config, {
          method: "DELETE",
          key: list[0],
        });
        if (!res.ok && res.status !== 404) {
          throw new Error(`r2 delete failed (${res.status})`);
        }
        return;
      }

      const xml =
        `<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>` +
        list.map((k) => `<Object><Key>${escapeXml(k)}</Key></Object>`).join("") +
        `</Delete>`;
      const body = textEncoder.encode(xml);
      const md5Buf = await crypto.subtle.digest("MD5", body);
      const contentMd5 = btoa(String.fromCharCode(...new Uint8Array(md5Buf)));

      const res = await signedS3Fetch(config, {
        method: "POST",
        query: { delete: "" },
        headers: {
          "Content-Type": "application/xml",
          "Content-MD5": contentMd5,
        },
        body,
      });
      if (!res.ok) {
        throw new Error(`r2 batch delete failed (${res.status})`);
      }
    },

    async list({ prefix, cursor }): Promise<R2ListResultLike> {
      const res = await signedS3Fetch(config, {
        method: "GET",
        query: {
          "list-type": "2",
          prefix,
          "continuation-token": cursor,
        },
      });
      if (!res.ok) {
        throw new Error(`r2 list failed (${res.status})`);
      }
      const xml = await res.text();
      const objects: Array<{ key: string }> = [];
      for (const match of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) {
        objects.push({ key: decodeXmlEntities(match[1]) });
      }
      const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
      const nextTokenMatch = xml.match(
        /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/,
      );
      return {
        objects,
        truncated,
        cursor: nextTokenMatch ? decodeXmlEntities(nextTokenMatch[1]) : undefined,
      };
    },
  };
}

function createBindingImageStore(bucket: R2Bucket): ImageStore {
  return {
    mode: "r2-binding",

    async put(key, data, options) {
      await bucket.put(key, data, {
        httpMetadata: {
          contentType: options.contentType,
        },
        customMetadata: {
          exp: options.exp,
        },
      });
    },

    async get(key) {
      const obj = await bucket.get(key);
      if (!obj) return null;
      return {
        body: obj.body,
        size: obj.size,
        contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
        exp: obj.customMetadata?.exp,
      };
    },

    async head(key) {
      const obj = await bucket.head(key);
      if (!obj) return null;
      return {
        size: obj.size,
        contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
        exp: obj.customMetadata?.exp,
      };
    },

    async delete(keys) {
      await bucket.delete(keys);
    },

    async list(options) {
      const page = await bucket.list(options);
      return {
        objects: page.objects.map((o) => ({ key: o.key })),
        truncated: page.truncated,
        cursor: page.truncated ? page.cursor : undefined,
      };
    },
  };
}

export function createImageStore(env: ImageStoreEnv): ImageStore {
  const s3Config = resolveS3Config(env);
  if (s3Config) {
    return createS3ImageStore(s3Config);
  }
  return createBindingImageStore(env.BUCKET);
}
