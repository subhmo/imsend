"use client";

import { useSyncExternalStore } from "react";

// Emil Kowalski easing curves (zero bounce across click/state interactions)
export const EASE_SNAPPY = [0.23, 1, 0.32, 1] as const;
export const EASE_ONSCREEN = [0.77, 0, 0.175, 1] as const;
export const EASE_SHEET = [0.32, 0.72, 0, 1] as const;

export const SPRING_SMOOTH = {
  type: "spring" as const,
  duration: 0.32,
  bounce: 0,
};

export const SPRING_PROGRESS = {
  type: "spring" as const,
  duration: 0.26,
  bounce: 0,
};

const HOVER_QUERY = "(hover: hover) and (pointer: fine)";
const MOBILE_QUERY = "(max-width: 639px)";

function subscribeMedia(query: string) {
  return (callback: () => void): (() => void) => {
    const mql = window.matchMedia(query);
    mql.addEventListener("change", callback);
    return () => mql.removeEventListener("change", callback);
  };
}

const subscribeHover = subscribeMedia(HOVER_QUERY);
const subscribeMobile = subscribeMedia(MOBILE_QUERY);

export function useCanHover(): boolean {
  return useSyncExternalStore(
    subscribeHover,
    () => window.matchMedia(HOVER_QUERY).matches,
    () => false,
  );
}

export function useIsMobile(): boolean {
  return useSyncExternalStore(
    subscribeMobile,
    () => window.matchMedia(MOBILE_QUERY).matches,
    () => false,
  );
}
