"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  motion,
  type PanInfo,
  useReducedMotion,
} from "framer-motion";
import {
  Cancel01Icon,
  Copy01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { EASE_SHEET, EASE_SNAPPY, useIsMobile } from "@/lib/motion";

type TabId = "multipart" | "raw" | "response";

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "multipart", label: "multipart" },
  { id: "raw", label: "raw" },
  { id: "response", label: "response" },
];

const RESPONSE_SAMPLE = `{
  "id": "2db9eca1b2c3d4e5f67890",
  "url": "https://<origin>/i/2db9eca1b2c3d4e5f67890",
  "mime": "image/png",
  "size": 142810,
  "expires_at": "2026-12-24T13:00:00.000Z"
}`;

function useOrigin(): string {
  return useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "https://<origin>",
  );
}

function getClipInset(index: number, count: number): string {
  const left = (index / count) * 100;
  const right = ((count - 1 - index) / count) * 100;
  return `inset(0% ${right}% 0% ${left}% round 6px)`;
}

export function ApiDialog() {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>("multipart");
  const [copied, setCopied] = useState(false);

  const origin = useOrigin();
  const isMobile = useIsMobile();
  const shouldReduceMotion = useReducedMotion();
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const endpoint = `${origin}/api/v1/upload`;
  const snippets: Record<TabId, { heading: string; code: string }> = {
    multipart: {
      heading: "multipart/form-data",
      code: `curl -X POST ${endpoint} \\\n  -F "file=@image.png"`,
    },
    raw: {
      heading: "raw binary",
      code: `curl -X POST ${endpoint} \\\n  -H "Content-Type: image/png" \\\n  --data-binary "@image.png"`,
    },
    response: {
      heading: "201 created",
      code: RESPONSE_SAMPLE.replaceAll("https://<origin>", origin),
    },
  };

  const current = snippets[activeTab];
  const activeIndex = TABS.findIndex((t) => t.id === activeTab);
  const clipPath = getClipInset(activeIndex, TABS.length);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function handleTabChange(id: TabId) {
    setActiveTab(id);
    setCopied(false);
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard denial silently
    }
  }

  function handleDragEnd(_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) {
    // Momentum-based dismiss (~0.11 px/ms threshold -> ~110 px/s, plus generous drag distance)
    if (info.offset.y > 96 || info.velocity.y > 320) {
      setOpen(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="inline-flex h-11 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-md px-3 font-mono text-xs font-medium text-muted-foreground transition-colors duration-150 ease-snappy hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:h-9"
      >
        api
      </button>

      {mounted &&
        createPortal(
          <AnimatePresence>
            {open && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="api-dialog-title"
                className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6"
              >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22, ease: EASE_SNAPPY }}
              onClick={() => setOpen(false)}
              className="fixed inset-0 bg-black/45"
            />

            <motion.div
              drag={isMobile && !shouldReduceMotion ? "y" : false}
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0.08, bottom: 0.55 }}
              onDragEnd={isMobile ? handleDragEnd : undefined}
              initial={
                shouldReduceMotion
                  ? { opacity: 0 }
                  : isMobile
                    ? { y: "100%", opacity: 1 }
                    : { opacity: 0, y: 14, filter: "blur(2px)" }
              }
              animate={
                shouldReduceMotion
                  ? { opacity: 1 }
                  : isMobile
                    ? { y: 0, opacity: 1 }
                    : { opacity: 1, y: 0, filter: "blur(0px)" }
              }
              exit={
                shouldReduceMotion
                  ? { opacity: 0 }
                  : isMobile
                    ? { y: "100%", opacity: 1 }
                    : { opacity: 0, y: 10, filter: "blur(2px)" }
              }
              transition={{
                duration: isMobile ? 0.36 : 0.24,
                ease: isMobile ? EASE_SHEET : EASE_SNAPPY,
              }}
              className="relative z-10 flex max-h-[88dvh] w-full min-w-0 flex-col overflow-hidden rounded-t-2xl border border-b-0 border-border bg-popover pb-[env(safe-area-inset-bottom)] text-popover-foreground sm:max-h-[85dvh] sm:max-w-xl sm:rounded-lg sm:border-b sm:pb-0"
            >
              {isMobile && (
                <div className="flex justify-center pt-2.5 pb-1">
                  <span
                    aria-hidden="true"
                    className="h-1 w-9 rounded-full bg-border"
                  />
                </div>
              )}

              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4 sm:px-6">
                <div className="flex min-w-0 flex-col gap-1">
                  <h2
                    id="api-dialog-title"
                    className="font-mono text-sm font-medium text-foreground"
                  >
                    POST /api/v1/upload
                  </h2>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    No API key required. 10 MB max, 24h.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close api dialog"
                  className="inline-flex size-10 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-snappy hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:size-8"
                >
                  <HugeiconsIcon
                    icon={Cancel01Icon}
                    strokeWidth={1.75}
                    className="size-4"
                  />
                </button>
              </div>

              <div className="flex min-w-0 flex-col gap-4 overflow-y-auto px-5 py-5 sm:gap-5 sm:px-6">
                {/* Synchronized clip-path tab switcher (Emil Kowalski pattern) */}
                <div
                  role="tablist"
                  aria-label="API example format"
                  className="relative grid w-full grid-cols-3 rounded-lg border border-border bg-muted/60 p-1"
                >
                  {TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === tab.id}
                      onClick={() => handleTabChange(tab.id)}
                      className="relative z-10 inline-flex h-9 cursor-pointer touch-manipulation items-center justify-center rounded-md font-mono text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:h-8"
                    >
                      {tab.label}
                    </button>
                  ))}

                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-1 grid grid-cols-3 rounded-md bg-foreground text-background transition-[clip-path] duration-250 ease-snappy"
                    style={{ clipPath }}
                  >
                    {TABS.map((tab) => (
                      <span
                        key={tab.id}
                        className="inline-flex h-9 items-center justify-center font-mono text-xs font-medium sm:h-8"
                      >
                        {tab.label}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">
                      {current.heading}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopy}
                      aria-label={`Copy ${current.heading}`}
                      className="inline-flex h-9 shrink-0 cursor-pointer touch-manipulation items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors duration-150 ease-snappy hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:h-7 sm:px-2"
                    >
                      <AnimatePresence mode="popLayout" initial={false}>
                        <motion.span
                          key={copied ? "check" : "copy"}
                          initial={
                            shouldReduceMotion
                              ? { opacity: 0 }
                              : { opacity: 0, filter: "blur(2px)" }
                          }
                          animate={
                            shouldReduceMotion
                              ? { opacity: 1 }
                              : { opacity: 1, filter: "blur(0px)" }
                          }
                          exit={
                            shouldReduceMotion
                              ? { opacity: 0 }
                              : { opacity: 0, filter: "blur(2px)" }
                          }
                          transition={{ duration: 0.16, ease: EASE_SNAPPY }}
                          className="inline-flex items-center gap-1.5"
                        >
                          {copied ? (
                            <HugeiconsIcon
                              icon={Tick02Icon}
                              strokeWidth={1.75}
                              className="size-3.5"
                            />
                          ) : (
                            <HugeiconsIcon
                              icon={Copy01Icon}
                              strokeWidth={1.75}
                              className="size-3.5"
                            />
                          )}
                          <span>{copied ? "Copied" : "Copy"}</span>
                        </motion.span>
                      </AnimatePresence>
                    </button>
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    <motion.pre
                      key={activeTab}
                      initial={
                        shouldReduceMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: 4, filter: "blur(2px)" }
                      }
                      animate={
                        shouldReduceMotion
                          ? { opacity: 1 }
                          : { opacity: 1, y: 0, filter: "blur(0px)" }
                      }
                      exit={
                        shouldReduceMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: -4, filter: "blur(2px)" }
                      }
                      transition={{ duration: 0.18, ease: EASE_SNAPPY }}
                      className="w-full max-w-full overflow-x-auto rounded-md border border-border bg-card p-3.5 font-mono text-xs leading-relaxed text-foreground sm:p-4"
                    >
                      <code>{current.code}</code>
                    </motion.pre>
                  </AnimatePresence>
                </div>
              </div>
            </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}
