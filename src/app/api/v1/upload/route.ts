import { getCloudflareContext } from "@opennextjs/cloudflare";
import {
  ImageValidationError,
  MAX_UPLOAD_BYTES,
  readStreamWithLimit,
  stripImageMetadata,
} from "@/lib/image-strip";
import { createImageStore, type ImageStoreEnv } from "@/lib/r2-client";
import { generateObjectTarget } from "@/lib/storage";

const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
const RATE_LIMIT_WINDOW_SECONDS = 60;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function isAllowedRawContentType(contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    mime === "" ||
    mime.startsWith("image/") ||
    mime === "application/octet-stream"
  );
}

async function extractUploadBytes(request: Request): Promise<Uint8Array> {
  const contentType = request.headers.get("content-type") ?? "";
  const lowerContentType = contentType.toLowerCase();
  const isMultipart = lowerContentType.startsWith("multipart/form-data");

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    const maxRequestBytes = isMultipart
      ? MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES
      : MAX_UPLOAD_BYTES;
    if (Number.isFinite(contentLength) && contentLength > maxRequestBytes) {
      throw new ImageValidationError(
        413,
        "payload_too_large",
        `image exceeds ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB limit`,
      );
    }
  }

  if (!request.body) {
    throw new ImageValidationError(400, "empty_body", "request body is empty");
  }

  if (isMultipart) {
    const rawFormBytes = await readStreamWithLimit(
      request.body,
      MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES,
    );
    let formData: FormData;
    try {
      formData = await new Response(rawFormBytes, {
        headers: { "Content-Type": contentType },
      }).formData();
    } catch {
      throw new ImageValidationError(
        400,
        "invalid_multipart",
        "could not parse multipart/form-data body",
      );
    }

    const field = formData.get("file");
    if (!(field instanceof Blob)) {
      throw new ImageValidationError(
        400,
        "missing_file",
        'missing "file" field in multipart/form-data',
      );
    }
    if (field.size === 0) {
      throw new ImageValidationError(400, "empty_file", "uploaded file is empty");
    }
    if (field.size > MAX_UPLOAD_BYTES) {
      throw new ImageValidationError(
        413,
        "payload_too_large",
        `image exceeds ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB limit`,
      );
    }

    return new Uint8Array(await field.arrayBuffer());
  }

  if (!isAllowedRawContentType(contentType)) {
    throw new ImageValidationError(
      415,
      "unsupported_media_type",
      "unsupported content-type; send multipart/form-data or image binary",
    );
  }

  return readStreamWithLimit(request.body, MAX_UPLOAD_BYTES);
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      "Access-Control-Max-Age": "86400",
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  try {
    const { env } = await getCloudflareContext({ async: true });

    // Never log or persist the caller IP; pass strictly to the native limiter
    const rateKey = request.headers.get("cf-connecting-ip") ?? "local";
    const { success } = await env.UPLOAD_LIMITER.limit({ key: rateKey });
    if (!success) {
      return jsonResponse(
        { error: "rate limit exceeded; retry shortly" },
        429,
        { "Retry-After": String(RATE_LIMIT_WINDOW_SECONDS) },
      );
    }

    const rawBytes = await extractUploadBytes(request);
    const stripped = stripImageMetadata(rawBytes);
    const target = generateObjectTarget(Date.now());
    const store = createImageStore(env as ImageStoreEnv);

    await store.put(target.key, stripped.data, {
      contentType: stripped.mime,
      exp: String(target.expMs),
    });

    const origin = new URL(request.url).origin;
    return jsonResponse(
      {
        id: target.id,
        url: `${origin}/i/${target.id}`,
        mime: stripped.mime,
        size: stripped.data.byteLength,
        expires_at: target.expiresAt,
      },
      201,
    );
  } catch (error) {
    if (error instanceof ImageValidationError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    return jsonResponse({ error: "upload failed" }, 500);
  }
}
