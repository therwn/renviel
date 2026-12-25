import { createContext, useContext, useEffect, useState } from "react";

export type Theme = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

interface ThemeCtx {
  theme: Theme;
  resolved: ResolvedTheme;
  setTheme: (t: Theme) => void;
}

const Ctx = createContext<ThemeCtx>({
  theme: "dark",
  resolved: "dark",
  setTheme: () => {},
});

export const useTheme = () => useContext(Ctx);

export function ThemeProvider({
  theme,
  onChange,
  children,
}: {
  theme: Theme;
  onChange: (t: Theme) => void;
  children: React.ReactNode;
}) {
  const [resolved, setResolved] = useState<ResolvedTheme>("dark");

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const r: ResolvedTheme =
        theme === "system" ? (mq.matches ? "dark" : "light") : theme;
      setResolved(r);
      document.documentElement.classList.toggle("dark", r === "dark");
      document.documentElement.style.colorScheme = r;
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  return (
    <Ctx.Provider value={{ theme, resolved, setTheme: onChange }}>
      {children}
    </Ctx.Provider>
  );
}
