// The snapshot a refresh writes, what changed since the last one, and the command line (PLAN.md
// section 17, "Keeping it current"). Pure: main.ts does the reading and writing.

import { TrafficSnapshotSchema, type TrafficSnapshot } from "@sandtable/model";
import type { ScanTraffic } from "@sandtable/canton-client";

// What Scan does not publish, the synchronizer's own parameters, until a maintainer knows better and
// edits the file: a refresh keeps what the file says.
export const DEFAULT_ASSUMED: TrafficSnapshot["assumed"] = {
  baseEventCost: 0,
  freeConfirmationResponses: true,
  protocolVersion: null,
  why: "Scan does not publish the synchronizer's dynamic parameters. Splice's SV app never sets base_event_cost, so it is 0, and turns on free_confirmation_responses by default (spike F28). The protocol version is not known.",
};

// The source is the URL read, a Scan's or a page that republishes a Scan's DSO info: both answer the
// same response, so both are a "scan" source.
export function snapshotFrom(read: ScanTraffic, input: { network: string; url: string; readAt: string; previous: TrafficSnapshot | null }): TrafficSnapshot {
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

// One line per value that differs, "fees.extraTrafficPrice: 16.67 → 60", for the review.
export function changes(previous: TrafficSnapshot | null, next: TrafficSnapshot): string[] {
  if (previous === null) return ["A new snapshot: there was none before."];
  const lines: string[] = [];
  const walk = (before: unknown, after: unknown, path: string): void => {
    if (before !== null && after !== null && typeof before === "object" && typeof after === "object") {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
        walk((before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key], path === "" ? key : `${path}.${key}`);
      return;
    }
    if (JSON.stringify(before) !== JSON.stringify(after)) lines.push(`${path}: ${JSON.stringify(before) ?? "none"} → ${JSON.stringify(after) ?? "none"}`);
  };
  walk(previous, next, "");
  return lines;
}

export class UsageError extends Error {}

export const USAGE = `Reads a Splice network's traffic fees and prices from one of its Scans, and writes them for review.

  npm run traffic:snapshot -- --scan <url> [--network mainnet]
  npm run traffic:snapshot -- --dso <url> [--network mainnet]

  --scan <url>        A Scan of the network, such as https://scan.example.org. One GET of
                      <url>/api/scan/v1/dso is made; nothing is sent but the request.
  --dso <url>         A page that answers what a Scan's /v1/dso does, read as written, for a
                      network whose Scans only answer allowlisted addresses. MainNet's:
                      https://docs.global.canton.network.sync.global/dso
  --network <name>    The file to write, stacks/networks/<name>.json. Default mainnet.
  --dry-run           Print what would change, and write nothing.

Give one of --scan and --dso.`;

export interface CommandLine {
  // Exactly one of the two, unless help.
  scan: string | null;
  dso: string | null;
  network: string;
  dryRun: boolean;
  help: boolean;
}

function httpUrl(flag: string, text: string, example: string): void {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UsageError(`${flag} is a URL, such as ${example}, not ${text}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UsageError(`${flag} is a URL, such as ${example}, not ${text}`);
  if (url.search !== "" || url.hash !== "") throw new UsageError(`${flag} is read without a query or fragment: ${text}`);
}

export function parseCommandLine(argv: readonly string[]): CommandLine {
  const line: CommandLine = { scan: null, dso: null, network: "mainnet", dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    const value = (): string => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`${word} needs a value`);
      i += 1;
      return next;
    };
    if (word === "--scan") line.scan = value();
    else if (word === "--dso") line.dso = value();
    else if (word === "--network") line.network = value();
    else if (word === "--dry-run") line.dryRun = true;
    else if (word === "--help" || word === "-h") line.help = true;
    else throw new UsageError(`unknown argument ${word}`);
  }
  if (line.help) return line;
  if (line.scan === null && line.dso === null) throw new UsageError("name a Scan with --scan <url>, or a DSO info page with --dso <url>");
  if (line.scan !== null && line.dso !== null) throw new UsageError("give one of --scan and --dso, not both");
  if (line.scan !== null) httpUrl("--scan", line.scan, "https://scan.example.org");
  if (line.dso !== null) httpUrl("--dso", line.dso, "https://docs.example.org/dso");
  if (!/^[a-z][a-z0-9-]*$/.test(line.network)) throw new UsageError("--network is lowercase letters, digits, and hyphens");
  return line;
}
