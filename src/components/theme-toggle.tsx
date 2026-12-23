"use client";

import { Moon02Icon, Sun03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useTheme } from "next-themes";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();

  function handleToggle() {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  }

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label="Toggle theme"
      className="relative inline-flex size-11 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-snappy hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:size-9"
    >
      <HugeiconsIcon
        icon={Sun03Icon}
        strokeWidth={1.75}
        className="hidden size-4 dark:block"
      />
      <HugeiconsIcon
        icon={Moon02Icon}
        strokeWidth={1.75}
        className="block size-4 dark:hidden"
      />
    </button>
  );
}
