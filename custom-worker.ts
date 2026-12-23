// @ts-expect-error .open-next/worker.js is generated at build time by opennextjs-cloudflare
import { default as openNextHandler } from "./.open-next/worker.js";
import { createImageStore, type ImageStoreEnv } from "./src/lib/r2-client";
import { cleanupExpiredBuckets } from "./src/lib/storage";

const worker: ExportedHandler<CloudflareEnv> = {
  async fetch(request, env, ctx) {
    return openNextHandler.fetch(request, env, ctx);
  },

  async scheduled(controller, env, ctx) {
    const nowMs =
      typeof controller.scheduledTime === "number" &&
      Number.isFinite(controller.scheduledTime)
        ? controller.scheduledTime
        : Date.now();

    const store = createImageStore(env as ImageStoreEnv);
    ctx.waitUntil(
      cleanupExpiredBuckets(store, nowMs).catch(() => {
        // swallow errors inside waitUntil so the scheduled tick completes cleanly
      }),
    );
  },
};

export default worker;
