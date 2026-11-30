// The web modules this build mounts.
//
// Every features/<name>/web/index.ts that default-exports a WebModule is
// mounted. No feature has a web entry point yet, so the shell also carries a
// provisional network screen (src/demo) until features/network/web exists,
// and, in development, a gallery of the UI kit.

import { networkDemoModule } from "../demo/network/module.ts";
import { kitModule } from "../dev/kit-module.ts";
import type { WebModule } from "../provisional-contracts.ts";
import { arrangeModules } from "./registry.ts";

const features = import.meta.glob<WebModule>("../../../../features/*/web/index.{ts,tsx}", {
  eager: true,
  import: "default",
});

export function loadModules(): WebModule[] {
  const found = Object.values(features);
  const modules = [...found];
  if (!found.some((m) => m.name === networkDemoModule.name)) modules.push(networkDemoModule);
  if (import.meta.env.DEV) modules.push(kitModule);
  return arrangeModules(modules);
}
