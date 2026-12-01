import { useEffect, useMemo, useState } from "react";
import { ToastProvider } from "@sandtable/ui";
import { RouterProvider } from "../router/Router.tsx";
import { createWebContext } from "./context.ts";
import { ModuleOutlet } from "./ModuleOutlet.tsx";
import type { ShellModule } from "./screen.ts";
import type { Services } from "./services.ts";
import { Shell } from "./Shell.tsx";
import { applyThemePreference, loadThemePreference, saveThemePreference, type ThemePreference } from "./theme.ts";

interface AppProps {
  services: Services;
  modules: readonly ShellModule[];
  mock: boolean;
}

function localStorageOrNull(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function App({ services, modules, mock }: AppProps) {
  const ctx = useMemo(() => createWebContext(services), [services]);
  const [theme, setTheme] = useState<ThemePreference>(() => loadThemePreference(localStorageOrNull()));

  useEffect(() => services.startEvents(), [services]);

  useEffect(() => {
    applyThemePreference(document.documentElement, theme);
    saveThemePreference(localStorageOrNull(), theme);
  }, [theme]);

  return (
    <RouterProvider router={services.router}>
      <ToastProvider>
        <Shell services={services} ctx={ctx} modules={modules} theme={theme} onThemeChange={setTheme} mock={mock}>
          <ModuleOutlet services={services} ctx={ctx} modules={modules} />
        </Shell>
      </ToastProvider>
    </RouterProvider>
  );
}
