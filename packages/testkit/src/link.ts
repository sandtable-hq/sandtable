// Connects the fake driver to the fake nodes, so an engine test sees nodes come and go with their
// hosts: when the Canton host's container starts, every participant answers; when it stops, exits,
// or is removed, none does. The same for the Splice host and the validator apps, the SV app, and
// Scan. Onboarding is left to the test, through `onSpliceStarted`, because only the layout knows
// which secrets the hosts were started with.

import type { ComposeProject } from "@sandtable/model";
import type { FakeNodeAccess, NodeStatus } from "./fake-nodes.ts";
import type { FakeRuntimeDriver } from "./fake-runtime.ts";

export interface LinkOptions {
  project: string;
  // Container names of the shared hosts.
  canton: string;
  splice: string;
  // Called after `up` started or recreated the Splice host, with the project it was given.
  onSpliceStarted?: (project: ComposeProject) => void;
}

export function linkFakes(driver: FakeRuntimeDriver, nodes: FakeNodeAccess, options: LinkOptions): void {
  const participants = (status: NodeStatus): void => {
    for (const unit of nodes.units()) nodes.setParticipantStatus(unit, status);
  };
  const apps = (status: NodeStatus): void => {
    for (const unit of nodes.units()) if (status !== "up" || nodes.operatorPartyOf(unit) !== null) nodes.setValidatorAppStatus(unit, status);
    nodes.setSvStatus(status);
    nodes.setScanStatus(status);
  };
  driver.onUp((project, started) => {
    if (project.project !== options.project) return;
    if (started.includes(options.canton)) participants("up");
    if (started.includes(options.splice)) {
      apps("up");
      options.onSpliceStarted?.(project);
    }
  });
  driver.onEffect((effect) => {
    if (effect.project !== options.project || !["stopped", "exited", "removed", "left-temporary"].includes(effect.kind)) return;
    if (effect.name === options.canton) participants("down");
    if (effect.name === options.splice) apps("down");
  });
}
