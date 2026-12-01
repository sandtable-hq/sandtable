// The web modules this build mounts.
//
// Every features/<name>/web/index.ts or index.tsx that default-exports a WebModule is mounted. The
// network screen is features/network/web. In development the shell adds a gallery of the UI kit.

import { kitModule } from "../dev/kit-module.ts";
import { arrangeModules } from "./registry.ts";
import type { ShellModule } from "./screen.ts";

const features = import.meta.glob<ShellModule>("../../../../features/*/web/index.{ts,tsx}", {
  eager: true,
  import: "default",
});

export function loadModules(): ShellModule[] {
  const modules = Object.values(features);
  if (import.meta.env.DEV) modules.push(kitModule);
  return arrangeModules(modules);
}
