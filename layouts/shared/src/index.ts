// @sandtable/layout-shared: the default layout. One Canton process for every Canton node, one
// Splice process for every Splice app, and one Postgres, from upstream LocalNet's files used
// unmodified plus generated configuration (PLAN.md section 6.2).

import type { Layout } from "@sandtable/model";
import { classifyShared, hostsOfShared } from "./classify.ts";
import { renderShared } from "./render.ts";
import { applySteps, releaseSteps } from "./steps.ts";

export const sharedLayout: Layout = {
  name: "shared",
  render: renderShared,
  classify: classifyShared,
  hostsOf: hostsOfShared,
  apply: applySteps,
  release: releaseSteps,
};

export { COLD_START_SECONDS, PER_VALIDATOR_SECONDS, RESTART_SECONDS, classifyShared, hostsOfShared } from "./classify.ts";
export { checkMerged, frozenSections } from "./merged.ts";
export { cantonMemory, estimateMiB, javaOptions, spliceMemory, type HostMemory } from "./memory.ts";
export { recordOf, recordPath, type RecordedService, type RecordedUnit, type SharedRecord } from "./record.ts";
export { additionalConfigVariable, containerName, projectName, renderShared } from "./render.ts";
export {
  APPLIED_FILE,
  EFFECTIVE_FILE,
  applySteps,
  checkConfigStep,
  createDatabasesStep,
  dropDatabasesStep,
  releaseSteps,
  restartHostsStep,
  startPostgresStep,
  waitReadyStep,
  writeConfigStep,
} from "./steps.ts";
export { ENDPOINT_SERVICE, HOSTS, INCLUDE_SLOT, SERVICES, UPSTREAM_FILES } from "./upstream.ts";
export { override, toYaml, Tagged, type YamlValue } from "./yaml.ts";
