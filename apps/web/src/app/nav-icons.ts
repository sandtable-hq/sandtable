// The icon each module gets in the sidebar. The model's NavItem has no icon, so the shell picks one
// by module name, then by the last segment of its path. A module the shell does not know gets a
// neutral one. Pure, so it is tested without Vite.

import type { NavItem } from "@sandtable/model";
import type { IconName } from "@sandtable/ui/icons";

const BY_NAME: Readonly<Record<string, IconName>> = {
  network: "network",
  connect: "plug",
  wallet: "transfer",
  deploy: "deploy",
  ledger: "ledger",
  workflows: "workflow",
  topology: "topology",
  traffic: "traffic",
  permissions: "permissions",
  agents: "key",
  "ui-kit": "kit",
  kit: "kit",
};

export const FALLBACK_NAV_ICON: IconName = "chevron-right";

export function navIcon(module: { name: string; nav: Pick<NavItem, "path"> }): IconName {
  const byName = Object.hasOwn(BY_NAME, module.name) ? BY_NAME[module.name] : undefined;
  if (byName) return byName;
  const segment =
    module.nav.path
      .split("/")
      .filter((s) => s.length > 0)
      .pop() ?? "";
  const byPath = Object.hasOwn(BY_NAME, segment) ? BY_NAME[segment] : undefined;
  return byPath ?? FALLBACK_NAV_ICON;
}
