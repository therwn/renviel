// The theme in a small window without the app's ThemeProvider (computer use's
// pill and cursor overlay): index.html paints the stored choice as the `dark`
// class before the first paint; this keeps it following the main window's
// changes (a `storage` event on `renviel-theme`) and the system's, and reads it.
import { useEffect, useState } from "react";

const KEY = "renviel-theme";

function apply(): "dark" | "light" {
  const root = document.documentElement;
  let t = "dark";
  try {
    t = localStorage.getItem(KEY) ?? "dark";
  } catch {
    /* no storage: the default */
  }
  const dark = t === "dark" || (t === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  root.classList.toggle("dark", !!dark);
  root.style.colorScheme = dark ? "dark" : "light";
  return dark ? "dark" : "light";
}

export function useWindowTheme(): "dark" | "light" {
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light",
  );
  useEffect(() => {
    const again = () => setTheme(apply());
    again();
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) again();
    };
    window.addEventListener("storage", onStorage);
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener("change", again);
    return () => {
      window.removeEventListener("storage", onStorage);
      mq?.removeEventListener("change", again);
    };
  }, []);
  return theme;
}
