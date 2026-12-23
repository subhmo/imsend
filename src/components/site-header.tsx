import { ApiDialog } from "@/components/api-dialog";
import { ThemeToggle } from "@/components/theme-toggle";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 w-full border-b border-border bg-background">
      <div className="mx-auto flex h-14 w-full max-w-2xl items-center justify-between gap-4 px-4 sm:h-16 sm:px-6 md:px-8">
        <span className="font-mono text-sm font-medium tracking-tight text-foreground select-none">
          imsend
        </span>
        <nav aria-label="Actions" className="flex items-center gap-1.5">
          <ApiDialog />
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}
