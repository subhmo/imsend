"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
} from "framer-motion";
import {
  AlertCircleIcon,
  Copy01Icon,
  Download04Icon,
  LinkSquare02Icon,
  Tick02Icon,
  Upload04Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  EASE_SNAPPY,
  SPRING_PROGRESS,
  SPRING_SMOOTH,
} from "@/lib/motion";
import { cn } from "@/lib/utils";

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

const FORMAT_LABELS = ["PNG", "JPG", "WebP", "GIF", "AVIF"];
const SPEC_LABELS = ["10 MB max", "24h"];

interface UploadResponse {
  id: string;
  url: string;
  mime: string;
  size: number;
  expires_at: string;
}

type UploadPhase = "idle" | "uploading" | "processing" | "done";

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCountdown(expiresAtIso: string, nowMs: number): string {
  const remainingMs = Math.max(0, Date.parse(expiresAtIso) - nowMs);
  const totalSec = Math.floor(remainingMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  return [hours, minutes, seconds]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function formatExpiryTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function CornerTick({
  position,
  active,
  reduced,
}: {
  position: "tl" | "tr" | "bl" | "br";
  active: boolean;
  reduced: boolean;
}) {
  const inset = active ? 10 : 16;
  const baseClass =
    position === "tl"
      ? "top-0 left-0 border-t border-l rounded-tl-xs"
      : position === "tr"
        ? "top-0 right-0 border-t border-r rounded-tr-xs"
        : position === "bl"
          ? "bottom-0 left-0 border-b border-l rounded-bl-xs"
          : "bottom-0 right-0 border-b border-r rounded-br-xs";

  const x =
    position === "tl" || position === "bl" ? inset : -inset;
  const y =
    position === "tl" || position === "tr" ? inset : -inset;

  return (
    <motion.span
      aria-hidden="true"
      initial={false}
      animate={
        reduced
          ? { opacity: active ? 0.9 : 0 }
          : { x, y, opacity: active ? 1 : 0.35 }
      }
      transition={SPRING_SMOOTH}
      className={cn(
        "pointer-events-none absolute size-3",
        baseClass,
        active ? "border-foreground" : "border-border",
      )}
    />
  );
}

export function Uploader() {
  // Strictly in-memory ephemeral state. Never persisted anywhere.
  const [phase, setPhase] = useState<UploadPhase>("idle");
  const [progress, setProgress] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const shouldReduceMotion = Boolean(useReducedMotion());

  const inputRef = useRef<HTMLInputElement | null>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const dragDepthRef = useRef(0);

  const uploadFile = useCallback((file: File) => {
    setError(null);
    setCopied(false);

    if (file.size === 0) {
      setError("Selected file is empty.");
      return;
    }

    if (file.size > MAX_BYTES) {
      setError("Image exceeds the 10 MB limit.");
      return;
    }

    if (file.type && !ALLOWED_TYPES.has(file.type.toLowerCase())) {
      setError("Unsupported format. Allowed: PNG, JPG, WebP, GIF, AVIF.");
      return;
    }

    xhrRef.current?.abort();

    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    setPhase("uploading");
    setProgress(0);
    setResult(null);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        setProgress(pct);
        if (pct >= 100) {
          setPhase("processing");
        }
      }
    };

    xhr.onload = () => {
      xhrRef.current = null;
      let parsed: Partial<UploadResponse> & { error?: string } = {};
      try {
        parsed = JSON.parse(xhr.responseText);
      } catch {
        // non-JSON fallback handled below
      }

      if (xhr.status === 201 && parsed.id && parsed.url && parsed.expires_at) {
        setResult({
          id: parsed.id,
          url: parsed.url,
          mime: parsed.mime ?? "application/octet-stream",
          size: parsed.size ?? file.size,
          expires_at: parsed.expires_at,
        });
        setNowMs(Date.now());
        setPhase("done");
        setProgress(100);
        return;
      }

      setPhase("idle");
      setProgress(0);
      setError(parsed.error ?? `Upload failed (HTTP ${xhr.status}).`);
    };

    xhr.onerror = () => {
      xhrRef.current = null;
      setPhase("idle");
      setProgress(0);
      setError("Network error while uploading image.");
    };

    xhr.onabort = () => {
      xhrRef.current = null;
    };

    const formData = new FormData();
    formData.append("file", file);
    xhr.open("POST", "/api/v1/upload", true);
    xhr.send(formData);
  }, []);

  useEffect(() => {
    function handlePaste(event: ClipboardEvent) {
      const items = event.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            event.preventDefault();
            uploadFile(blob);
            return;
          }
        }
      }
    }

    window.addEventListener("paste", handlePaste);
    return () => {
      window.removeEventListener("paste", handlePaste);
      xhrRef.current?.abort();
    };
  }, [uploadFile]);

  useEffect(() => {
    if (!result) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [result]);

  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      uploadFile(file);
    }
  }

  function handleDragEnter(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  }

  function handleDragOver(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  function handleDragLeave(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    dragDepthRef.current -= 1;
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDragging(false);
    }
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);

    const file = event.dataTransfer.files?.[0];
    if (file) {
      uploadFile(file);
    }
  }

  function handleReset() {
    xhrRef.current?.abort();
    setResult(null);
    setError(null);
    setCopied(false);
    setProgress(0);
    setPhase("idle");
  }

  async function handleCopyUrl() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy to clipboard.");
    }
  }

  function openPicker() {
    if (phase === "uploading" || phase === "processing") return;
    inputRef.current?.click();
  }

  function handleDropzoneKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openPicker();
    }
  }

  const imagePath = result ? `/i/${result.id}` : "";
  const isBusy = phase === "uploading" || phase === "processing";
  const viewKey = result ? "result" : isBusy ? "busy" : "idle";

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 sm:gap-5">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        onChange={handleFileChange}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
      />

      <AnimatePresence initial={false}>
        {error && (
          <motion.div
            key="error-banner"
            role="alert"
            initial={
              shouldReduceMotion
                ? { opacity: 0 }
                : { opacity: 0, y: -6, filter: "blur(2px)" }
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
            transition={{ duration: 0.2, ease: EASE_SNAPPY }}
            className="flex items-start gap-2.5 rounded-md border border-destructive/30 bg-card px-4 py-3 text-sm text-destructive"
          >
            <HugeiconsIcon
              icon={AlertCircleIcon}
              strokeWidth={1.75}
              className="mt-0.5 size-4 shrink-0"
            />
            <p className="min-w-0 leading-snug">{error}</p>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence mode="wait" initial={false}>
        {viewKey === "result" && result ? (
          <motion.div
            key="result"
            initial={
              shouldReduceMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 12, filter: "blur(3px)" }
            }
            animate={
              shouldReduceMotion
                ? { opacity: 1 }
                : { opacity: 1, y: 0, filter: "blur(0px)" }
            }
            exit={
              shouldReduceMotion
                ? { opacity: 0 }
                : { opacity: 0, y: -8, filter: "blur(2px)" }
            }
            transition={{ duration: 0.26, ease: EASE_SNAPPY }}
            className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card"
          >
            <div className="flex items-center justify-center border-b border-border bg-background p-4 sm:p-6">
              <motion.img
                src={imagePath}
                alt="Uploaded image preview"
                initial={
                  shouldReduceMotion
                    ? { opacity: 0 }
                    : { opacity: 0, clipPath: "inset(0 0 100% 0)" }
                }
                animate={
                  shouldReduceMotion
                    ? { opacity: 1 }
                    : { opacity: 1, clipPath: "inset(0 0 0% 0)" }
                }
                transition={{ duration: 0.34, ease: EASE_SNAPPY }}
                className="max-h-64 w-auto max-w-full rounded-sm border border-border object-contain sm:max-h-80"
              />
            </div>

            <div className="flex min-w-0 flex-col gap-4 p-4 sm:gap-5 sm:p-6">
              <motion.div
                initial={shouldReduceMotion ? undefined : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, delay: 0.04, ease: EASE_SNAPPY }}
                className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 overflow-x-auto rounded-md border border-border bg-background px-3.5 py-2.5 font-mono text-xs text-foreground select-all">
                  <span className="whitespace-nowrap">{result.url}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="inline-flex h-11 flex-1 cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground transition-colors duration-150 ease-snappy hover:bg-primary/85 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:h-9 sm:flex-none"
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
                  <a
                    href={imagePath}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open image in new tab"
                    className="inline-flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors duration-150 ease-snappy hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:size-9"
                  >
                    <HugeiconsIcon
                      icon={LinkSquare02Icon}
                      strokeWidth={1.75}
                      className="size-4"
                    />
                  </a>
                </div>
              </motion.div>

              <div className="h-px w-full bg-border" />

              <motion.dl
                initial={shouldReduceMotion ? undefined : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, delay: 0.08, ease: EASE_SNAPPY }}
                className="grid grid-cols-2 gap-x-6 gap-y-3 text-xs sm:grid-cols-3"
              >
                <div className="flex flex-col gap-1">
                  <dt className="text-muted-foreground">size</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {formatBytes(result.size)}
                  </dd>
                </div>
                <div className="flex flex-col gap-1">
                  <dt className="text-muted-foreground">type</dt>
                  <dd className="truncate font-mono text-foreground">
                    {result.mime}
                  </dd>
                </div>
                <div className="col-span-2 flex flex-col gap-1 sm:col-span-1">
                  <dt className="text-muted-foreground">expires in</dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {formatCountdown(result.expires_at, nowMs)}
                  </dd>
                </div>
              </motion.dl>

              <motion.div
                initial={shouldReduceMotion ? undefined : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, delay: 0.12, ease: EASE_SNAPPY }}
                className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Expires {formatExpiryTimestamp(result.expires_at)}. Refreshing
                  clears the link.
                </p>
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex h-11 w-full shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-md border border-border bg-background px-4 text-xs font-medium text-foreground transition-colors duration-150 ease-snappy hover:bg-muted focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none sm:h-9 sm:w-auto"
                >
                  Upload another
                </button>
              </motion.div>
            </div>
          </motion.div>
        ) : viewKey === "busy" ? (
          <motion.div
            key="busy"
            aria-busy="true"
            initial={
              shouldReduceMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 6, filter: "blur(2px)" }
            }
            animate={
              shouldReduceMotion
                ? { opacity: 1 }
                : { opacity: 1, y: 0, filter: "blur(0px)" }
            }
            exit={
              shouldReduceMotion
                ? { opacity: 0 }
                : { opacity: 0, y: -6, filter: "blur(2px)" }
            }
            transition={{ duration: 0.2, ease: EASE_SNAPPY }}
            className="flex min-h-64 w-full flex-col items-center justify-center gap-6 rounded-lg border border-border bg-card px-6 py-12 sm:min-h-72 sm:px-10 md:min-h-80"
          >
            <div className="flex w-full max-w-sm flex-col gap-3.5">
              <div className="flex items-center justify-between gap-4 text-xs">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={phase}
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
                    transition={{ duration: 0.16, ease: EASE_SNAPPY }}
                    className="font-medium text-foreground"
                  >
                    {phase === "uploading" ? "Uploading" : "Finishing"}
                  </motion.span>
                </AnimatePresence>
                <span className="font-mono text-muted-foreground tabular-nums">
                  {progress}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-border">
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: Math.max(0.04, progress / 100) }}
                  transition={SPRING_PROGRESS}
                  className="h-full w-full origin-left rounded-full bg-foreground"
                />
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="idle"
            initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={
              shouldReduceMotion
                ? { opacity: 0 }
                : { opacity: 0, y: -6, filter: "blur(2px)" }
            }
            transition={{ duration: 0.24, ease: EASE_SNAPPY }}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={openPicker}
            onKeyDown={handleDropzoneKeyDown}
            role="button"
            tabIndex={0}
            aria-label="Upload an image via click, drag and drop, or clipboard paste"
            className={cn(
              "relative flex min-h-64 w-full cursor-pointer touch-manipulation flex-col items-center justify-center gap-6 overflow-hidden rounded-lg border border-dashed px-5 py-12 text-center transition-colors duration-150 ease-snappy outline-none select-none focus-visible:border-foreground focus-visible:ring-2 focus-visible:ring-ring/40 sm:min-h-72 sm:gap-7 sm:px-8 sm:py-16 md:min-h-80",
              isDragging
                ? "border-foreground bg-muted"
                : "border-border bg-card hover:border-muted-foreground/60 hover:bg-muted/50",
            )}
          >
            <CornerTick position="tl" active={isDragging} reduced={shouldReduceMotion} />
            <CornerTick position="tr" active={isDragging} reduced={shouldReduceMotion} />
            <CornerTick position="bl" active={isDragging} reduced={shouldReduceMotion} />
            <CornerTick position="br" active={isDragging} reduced={shouldReduceMotion} />

            <motion.div
              animate={
                shouldReduceMotion
                  ? undefined
                  : { y: isDragging ? -3 : 0 }
              }
              transition={SPRING_SMOOTH}
              className={cn(
                "flex size-11 items-center justify-center rounded-lg border bg-background text-foreground transition-colors duration-150 ease-snappy sm:size-12",
                isDragging ? "border-foreground" : "border-border",
              )}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={isDragging ? "drop" : "upload"}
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
                  className="inline-flex items-center justify-center"
                >
                  {isDragging ? (
                    <HugeiconsIcon
                      icon={Download04Icon}
                      strokeWidth={1.75}
                      className="size-4 sm:size-5"
                    />
                  ) : (
                    <HugeiconsIcon
                      icon={Upload04Icon}
                      strokeWidth={1.75}
                      className="size-4 sm:size-5"
                    />
                  )}
                </motion.span>
              </AnimatePresence>
            </motion.div>

            <div className="flex max-w-md flex-col items-center gap-3">
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={isDragging ? "label-drop" : "label-idle"}
                  initial={
                    shouldReduceMotion
                      ? { opacity: 0 }
                      : { opacity: 0, y: 3, filter: "blur(2px)" }
                  }
                  animate={
                    shouldReduceMotion
                      ? { opacity: 1 }
                      : { opacity: 1, y: 0, filter: "blur(0px)" }
                  }
                  exit={
                    shouldReduceMotion
                      ? { opacity: 0 }
                      : { opacity: 0, y: -3, filter: "blur(2px)" }
                  }
                  transition={{ duration: 0.15, ease: EASE_SNAPPY }}
                  className="text-[15px] font-medium tracking-[-0.01em] text-foreground sm:text-base"
                >
                  {isDragging
                    ? "Release to upload"
                    : "Drop an image, click to browse, or paste"}
                </motion.p>
              </AnimatePresence>

              <div className="flex flex-col items-center gap-2.5 pt-0.5">
                <div className="flex flex-wrap items-center justify-center gap-1.5 font-mono text-[11px] sm:gap-2">
                  {FORMAT_LABELS.map((label) => (
                    <span
                      key={label}
                      className="rounded border border-border bg-background px-2 py-0.5 text-foreground/85"
                    >
                      {label}
                    </span>
                  ))}
                </div>
                <p className="font-mono text-xs text-muted-foreground">
                  {SPEC_LABELS.join(" · ")}
                </p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
