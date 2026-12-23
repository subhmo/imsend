import type { MetadataRoute } from "next";
import { headers } from "next/headers";

export const dynamic = "force-dynamic";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const hdrs = await headers();
  const host = hdrs.get("x-forwarded-host") ?? hdrs.get("host");
  const isLocal =
    !host ||
    host.startsWith("localhost") ||
    host.startsWith("127.0.0.1") ||
    host.startsWith("[::1]");
  const protocol = hdrs.get("x-forwarded-proto") ?? (isLocal ? "http" : "https");
  const origin = host ? `${protocol}://${host}` : "https://imsend.subhmondal.com";

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/i/", "/api/"],
      },
    ],
    sitemap: `${origin}/sitemap.xml`,
  };
}
