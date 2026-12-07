// A public network's dated snapshot from what one of its Scans publishes (PLAN.md section 17,
// "Keeping it current"): the same file for the maintainers' tool (tools/traffic-snapshot), which
// writes stacks/networks/<network>.json, and for a person's refresh from Sandtable, which keeps it in
// Sandtable's home. Pure: the reading and writing happen elsewhere.

import { TrafficSnapshotSchema, type TrafficSnapshot } from "@sandtable/model";

// What Scan does not publish, the synchronizer's own parameters, until a maintainer knows better and
// edits the file: a refresh keeps what the file says.
export const DEFAULT_ASSUMED: TrafficSnapshot["assumed"] = {
  baseEventCost: 0,
  freeConfirmationResponses: true,
  protocolVersion: null,
  why: "Scan does not publish the synchronizer's dynamic parameters. Splice's SV app never sets base_event_cost, so it is 0, and turns on free_confirmation_responses by default (spike F28). The protocol version is not known.",
};

// What a Scan publishes, as packages/canton-client reads it (readScanTraffic, readDsoTraffic).
export type ScanPublished = Pick<TrafficSnapshot, "fees" | "round" | "svs">;

// The source is the URL read, a Scan's or a page that republishes a Scan's DSO info: both answer the
// same response, so both are a "scan" source.
export function snapshotFrom(read: ScanPublished, input: { network: string; url: string; readAt: string; previous: TrafficSnapshot | null }): TrafficSnapshot {
  return TrafficSnapshotSchema.parse({
    network: input.network,
    readAt: input.readAt,
    source: { kind: "scan", url: input.url },
    fees: read.fees,
    round: read.round,
    svs: read.svs,
    assumed: input.previous?.assumed ?? DEFAULT_ASSUMED,
  });
}

// Whether a snapshot's source URL is a page that republishes a Scan's DSO info, read as written, rather
// than a Scan, whose /api/scan/v1/dso is read: the page's path ends in /dso, as MainNet's copy at
// https://docs.global.canton.network.sync.global/dso does.
export function isDsoPage(url: string): boolean {
  try {
    const path = new URL(url).pathname;
    return /\/dso\/?$/.test(path) && !path.includes("/api/scan/");
  } catch {
    return false;
  }
}
