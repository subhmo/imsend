import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createImageStore, type ImageStoreEnv } from "@/lib/r2-client";
import { computeExpiryStatus, parsePublicId } from "@/lib/storage";

function notFoundResponse(): Response {
  return new Response("not found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function goneResponse(): Response {
  return new Response("gone", {
    status: 410,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function buildImageHeaders(
  contentType: string,
  size: number,
  remainingSec: number,
): Headers {
  const headers = new Headers();
  headers.set("Content-Type", contentType);
  headers.set("Content-Length", String(size));
  headers.set("Content-Disposition", "inline");
  headers.set(
    "Cache-Control",
    `public, max-age=${remainingSec}, s-maxage=${remainingSec}, immutable`,
  );
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
  );
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

async function handleImageRequest(
  id: string,
  isHead: boolean,
): Promise<Response> {
  const parsed = parsePublicId(id);
  if (!parsed) {
    return notFoundResponse();
  }

  const { env, ctx } = await getCloudflareContext({ async: true });
  const store = createImageStore(env as ImageStoreEnv);

  if (isHead) {
    const headObj = await store.head(parsed.key);
    if (!headObj) return notFoundResponse();

    const expiry = computeExpiryStatus(headObj.exp, Date.now());
    if (!expiry.valid || expiry.expired) {
      ctx.waitUntil(store.delete(parsed.key).catch(() => {}));
      return goneResponse();
    }

    const headers = buildImageHeaders(
      headObj.contentType,
      headObj.size,
      expiry.remainingSec,
    );
    return new Response(null, { status: 200, headers });
  }

  const object = await store.get(parsed.key);
  if (!object) return notFoundResponse();

  const expiry = computeExpiryStatus(object.exp, Date.now());
  if (!expiry.valid || expiry.expired) {
    ctx.waitUntil(store.delete(parsed.key).catch(() => {}));
    return goneResponse();
  }

  const headers = buildImageHeaders(
    object.contentType,
    object.size,
    expiry.remainingSec,
  );
  return new Response(object.body, { status: 200, headers });
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  return handleImageRequest(id, false);
}

export async function HEAD(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  return handleImageRequest(id, true);
}
