// How a seed party is hosted (PLAN.md milestone B, phase B1): its own validator, `on`, which
// allocates it and so owns it, and the other validators that host it, each with a permission, under
// a confirmation threshold. The rules here are Canton's, as PLAN.md section 4 records them:
//
// - Submission includes Confirmation, which includes Observation.
// - The mediator needs confirmations from `threshold` hosts with Submission or Confirmation, so that
//   many must exist.
// - A local party with a threshold above 1 cannot submit: the Ledger API refuses with
//   DECENTRALIZED_PARTY_CANNOT_SUBMIT. Such a party acts through contracts made while its threshold
//   was 1, or as an external party (milestone X).
//
// The seed's spec checks (spec.ts, spec-v2.ts) call these, so both spec versions say the same.

import type { HostingPermission } from "./admin.ts";
import { revisionOf } from "./revision.ts";

export const HOSTING_PERMISSIONS = ["submission", "confirmation", "observation"] as const satisfies readonly HostingPermission[];

// A seed party's hosting fields, as the spec writes them.
export interface HostingFields {
  on: string;
  permission?: HostingPermission | undefined;
  alsoOn?: Readonly<Record<string, HostingPermission>> | undefined;
  threshold?: number | undefined;
}

export interface PartyHost {
  unit: string;
  permission: HostingPermission;
}

export interface PartyHosting {
  threshold: number;
  // The party's own validator first, then the others in the order the spec lists them.
  hosts: PartyHost[];
}

// The hosting a seed party asks for, defaults filled in: its own validator with Submission, and
// threshold 1.
export function hostingOf(party: HostingFields): PartyHosting {
  return {
    threshold: party.threshold ?? 1,
    hosts: [
      { unit: party.on, permission: party.permission ?? "submission" },
      ...Object.entries(party.alsoOn ?? {}).map(([unit, permission]) => ({ unit, permission })),
    ],
  };
}

// What hosting the seed applied, as recorded in the owner's state under "hosting:<alias>": the
// content hash of the hosting the entry asks for. The planner compares the same value.
export function hostingRevision(party: HostingFields): Promise<string> {
  return revisionOf(hostingOf(party));
}

// Whether the party is hosted on more than its own validator, or with anything but the defaults.
export function isMultiHosted(party: HostingFields): boolean {
  return Object.keys(party.alsoOn ?? {}).length > 0 || (party.threshold ?? 1) !== 1 || (party.permission ?? "submission") !== "submission";
}

export function hostOf(party: HostingFields, unit: string): PartyHost | undefined {
  return hostingOf(party).hosts.find((host) => host.unit === unit);
}

const confirms = (host: PartyHost): boolean => host.permission === "submission" || host.permission === "confirmation";

// The rules within one party's hosting. `field` is where the problem is: "alsoOn.<unit>",
// "threshold", or "permission".
export function hostingProblems(party: HostingFields): { field: string; message: string }[] {
  const problems: { field: string; message: string }[] = [];
  for (const unit of Object.keys(party.alsoOn ?? {}))
    if (unit === party.on)
      problems.push({ field: `alsoOn.${unit}`, message: `"${unit}" is the party's own validator, \`on\`: set how it hosts the party with \`permission\`` });
  const { threshold, hosts } = hostingOf(party);
  const confirming = hosts.filter(confirms).length;
  if (confirming === 0) problems.push({ field: "permission", message: "no host confirms for the party: give one host submission or confirmation" });
  else if (threshold > confirming)
    problems.push({
      field: "threshold",
      message: `threshold ${threshold} cannot be reached: ${confirming === 1 ? "only one host confirms" : `only ${confirming} hosts confirm`} (submission or confirmation)`,
    });
  if (threshold > 1) {
    const submitting = hosts.filter((host) => host.permission === "submission").map((host) => host.unit);
    if (submitting.length > 0)
      problems.push({
        field: party.permission === undefined && submitting.includes(party.on) ? "permission" : "threshold",
        message: `with threshold ${threshold} the party cannot submit, and Canton refuses it from a submission host: host it with confirmation on ${submitting.join(", ")}${submitting.includes(party.on) && party.permission === undefined ? ` (\`permission\` defaults to submission on ${party.on})` : ""}`,
      });
  }
  return problems;
}

// What a user on `unit` may do with the party: acting (actAs, executeAs) needs a submission host,
// reading (readAs, primaryParty) any host. Null when it may.
export function rightProblem(alias: string, party: HostingFields, unit: string, needs: "act" | "read"): string | null {
  const host = hostOf(party, unit);
  const hosts = hostingOf(party).hosts.map((item) => item.unit);
  if (host === undefined)
    return hosts.length === 1
      ? `"${alias}" is hosted on ${party.on}, not on ${unit}`
      : `"${alias}" is not hosted on ${unit}: its hosts are ${hosts.join(", ")}`;
  if (needs === "act" && host.permission !== "submission") return `"${alias}" is hosted on ${unit} with ${host.permission}: acting as it needs submission`;
  return null;
}
