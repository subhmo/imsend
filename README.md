# imsend

imsend is a simple tool for sharing images that disappear after 24 hours. You drop a file, pick one from disk, or paste from your clipboard and get a direct link right away. There are no accounts, no cookies, and no tracking.

The link only lives in React memory on the page. If you refresh, it's gone from the UI.

## How it works

Everything runs on one Cloudflare Worker (Next.js through OpenNext) backed by a private R2 bucket. There's no SQL database and no KV store.

```mermaid
flowchart LR
    User[Browser or curl] -->|POST /api/v1/upload| Worker[Cloudflare Worker]
    User -->|GET or HEAD /i/:id| Worker
    Worker --> Limit[Rate limiter<br/>15 req / 60s]
    Worker --> Check[Type check & cleanup<br/>src/lib/image-strip.ts]
    Worker --> R2[(Private R2 bucket<br/>imsend)]
    Cron[Cron trigger<br/>every 10 min] --> Cleanup[custom-worker.ts]
    Cleanup --> R2
```

Before anything is written to R2, `src/lib/image-strip.ts` checks magic bytes (it ignores file extensions and `Content-Type` headers) and accepts only PNG, JPEG, WebP, GIF, and AVIF up to 10 MB. It also strips embedded metadata like EXIF, GPS, XMP, IPTC, and comments without re-encoding pixels, while keeping ICC and sRGB color profiles intact so colors stay accurate.

The R2 bucket itself stays completely private. Images always stream back through `/i/<id>` on your own domain.

### Expiry without a database

Each upload gets an expiry timestamp 24 hours ahead (`86,400,000` ms) and lands in a 10-minute bucket prefix inside R2:

```mermaid
flowchart TD
    Now["nowMs = Date.now()"] --> Exp["expMs = nowMs + 86,400,000"]
    Exp --> Bucket["bucketHex = floor(expMs / 600,000) in 6 hex chars"]
    Exp --> Rand["randHex = 8 random bytes in 16 hex chars"]
    Bucket --> Id["Public ID: bucketHex + randHex (22 chars)"]
    Rand --> Id
    Bucket --> Key["R2 key: bucketHex/randHex"]
    Rand --> Key
```

- When someone opens `/i/<id>`, the worker checks `exp` in the object's custom metadata. Once it hits zero, it deletes the object in the background and returns `410 Gone`.
- A cron job in `custom-worker.ts` runs every 10 minutes (`*/10 * * * *`), scans the last 12 expired bucket prefixes (a 2-hour buffer in case a tick runs late), and deletes objects in batches of up to 1,000.
- As an extra safety net, add a 1-day Object Lifecycle Rule on the R2 bucket in the Cloudflare dashboard.

## API

`POST /api/v1/upload` is open and needs no API key. It's rate limited to 15 requests per 60 seconds per IP via Cloudflare's native rate limiter binding.

Multipart upload:

```bash
curl -X POST https://imsend.subhmondal.com/api/v1/upload \
  -F "file=@image.png"
```

Raw binary upload:

```bash
curl -X POST https://imsend.subhmondal.com/api/v1/upload \
  -H "Content-Type: image/png" \
  --data-binary "@image.png"
```

Example response (`201 Created`):

```json
{
  "id": "2db9eca1b2c3d4e5f67890",
  "url": "https://imsend.subhmondal.com/i/2db9eca1b2c3d4e5f67890",
  "mime": "image/png",
  "size": 142810,
  "expires_at": "2026-12-24T13:00:00.000Z"
}
```

`GET /i/<id>` and `HEAD /i/<id>` return the image inline while valid, `404` if missing or malformed, and `410` once expired.

## Deploying to Cloudflare Workers

1. Create a private R2 bucket named `imsend`:

   ```bash
   npx wrangler r2 bucket create imsend
   ```

   Keep `r2.dev` off and don't bind a public domain directly to the bucket. Point your custom domain to the Worker instead.

2. In Cloudflare under **R2 > imsend > Settings > Object lifecycle rules**, add a rule to delete objects after 1 day.

3. Build and deploy:

   ```bash
   pnpm deploy
   ```

## Local development

```bash
pnpm install
pnpm dev
```

Other scripts:

```bash
pnpm typecheck  # TypeScript check
pnpm lint       # ESLint
pnpm test       # Vitest unit tests
pnpm cf:build   # Build Worker bundle with OpenNext
pnpm preview    # Run built Worker locally with Wrangler
```

## License

MIT
