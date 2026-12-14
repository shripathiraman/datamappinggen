import { useEffect, useState } from "react";

// US-1202: Light / Dark / System, stored per browser (not on the user account).
// public/theme-init.js applies the same rules before first paint; keep the two in step.
export type ThemePref = "light" | "dark" | "system";
export const THEME_KEY = "dmg.theme";
export const THEME_CHOICES: { value: ThemePref; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

export function readThemePref(): ThemePref {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && darkQuery().matches);
  const root = document.documentElement;
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = dark ? "dark" : "light";
}

const listeners = new Set<(pref: ThemePref) => void>();

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, pref);
  } catch {
    // not persisted, still applies to this page view
  }
  applyTheme(pref);
  listeners.forEach((l) => l(pref));
}

/** App-wide: follow OS changes while on System, and choices made in other tabs. Call once at startup. */
export function watchTheme() {
  const query = darkQuery();
  const onOsChange = () => applyTheme(readThemePref());
  // Safari < 14 only has the deprecated addListener; never let this stop the app from rendering.
  if (typeof query.addEventListener === "function") query.addEventListener("change", onOsChange);
  else query.addListener?.(onOsChange);
  window.addEventListener("storage", (e) => {
    if (e.key !== THEME_KEY && e.key !== null) return;
    const pref = readThemePref();
    applyTheme(pref);
    listeners.forEach((l) => l(pref));
  });
}

export function useThemePref() {
  const [pref, setPref] = useState<ThemePref>(readThemePref);
  useEffect(() => {
    listeners.add(setPref);
    return () => {
      listeners.delete(setPref);
    };
  }, []);
  return [pref, setThemePref] as const;
}
