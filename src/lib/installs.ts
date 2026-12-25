import { useEffect, useReducer } from "react";
import { installsRunning, type Provider } from "../api";

/** Providers with a CLI install running, whoever started it; re-renders as
 *  that changes, so every Install button can wait for it (a second click
 *  used to start a second install racing the first). */
export function useInstallsRunning(): ReadonlySet<Provider> {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener("renviel:installs-changed", bump);
    return () => window.removeEventListener("renviel:installs-changed", bump);
  }, []);
  return installsRunning;
}
