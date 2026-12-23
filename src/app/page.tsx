import { SiteHeader } from "@/components/site-header";
import { Uploader } from "@/components/uploader";

export default function HomePage() {
  return (
    <div className="flex min-h-dvh w-full flex-col bg-background text-foreground">
      <SiteHeader />

      <main className="mx-auto flex w-full max-w-2xl flex-1 items-center justify-center px-4 py-10 pb-16 sm:px-6 sm:py-14 sm:pb-24 md:px-8">
        <section aria-labelledby="imsend-heading" className="w-full min-w-0">
          <h1 id="imsend-heading" className="sr-only">
            imsend: temporary image links that expire after 24 hours
          </h1>
          <h2 className="sr-only">
            Upload a PNG, JPG, WebP, GIF, or AVIF image up to 10 MB with no
            account
          </h2>
          <Uploader />
        </section>
      </main>
    </div>
  );
}
