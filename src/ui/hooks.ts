import * as React from "react";
import { useQuery } from "@tanstack/react-query";

import type { ThemeSource } from "./ipc";

const THEME_EVENT = "blocklist-theme-change";
const THEME_KEY = "theme-source";

export function readThemeSource(): ThemeSource {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    // Storage can be unavailable; the system setting applies.
  }
  return "system";
}

export function writeThemeSource(source: ThemeSource): void {
  try {
    localStorage.setItem(THEME_KEY, source);
  } catch {
    // Not persisted; still applied for this window.
  }
  applyTheme();
  window.dispatchEvent(new Event(THEME_EVENT));
}

export function prefersDark(): boolean {
  const source = readThemeSource();
  if (source === "system") return window.matchMedia("(prefers-color-scheme: dark)").matches;
  return source === "dark";
}

export function applyTheme(): void {
  document.documentElement.classList.toggle("dark", prefersDark());
}

/** Keeps the `dark` class on <html> in step with the chosen appearance. */
export function useTheme(): { dark: boolean } {
  const [dark, setDark] = React.useState(prefersDark);
  React.useEffect(() => {
    const update = () => {
      applyTheme();
      setDark(prefersDark());
    };
    update();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", update);
    window.addEventListener(THEME_EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      media.removeEventListener("change", update);
      window.removeEventListener(THEME_EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  return { dark };
}

export function useConnection() {
  return useQuery({
    queryKey: ["bridge", "connection"],
    queryFn: async () => {
      await window.blocklist.ipc.waitForReady();
      return true;
    },
    staleTime: Infinity,
  });
}

export function useEnvironment() {
  return useQuery({
    queryKey: ["bridge", "environment"],
    queryFn: async () => ({ dev: import.meta.env.DEV }),
    staleTime: Infinity,
  });
}
