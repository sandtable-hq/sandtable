// What experiment E16 (e16-host-ports.qual.ts) runs inside its probe containers and reads back, kept
// apart from Docker so it is tested without it: the probe script, the `docker run` arguments, how the
// probe's output and Docker's own JSON are read, and the sentences its findings say.
//
// The probe runs in the stack's canton image with bash as its entrypoint. That image is Digital
// Asset's base image, variant "full" (its io.digitalasset.image.variant label): glibc, busybox with
// every applet, bash, and the JDK (github.com/canton-network/canton-base-images,
// VARIANTS_QUICKREF.md). The script uses bash's /dev/tcp, so the name is resolved by glibc as any
// client's would be, through /etc/hosts and Docker's DNS, and nothing else is needed. getent,
// nslookup, and timeout are used only when present.

export const HOST_NAME = "host.docker.internal";
// What --add-host maps the name to: the host's gateway address as Docker sees it.
export const HOST_GATEWAY = `${HOST_NAME}:host-gateway`;

export interface ProbeTarget {
  // A short name, such as "json-api".
  label: string;
  port: number;
  path: string;
  // The Host header values to send, one request each.
  hosts: string[];
}

const SAFE = { label: /^[a-z0-9-]+$/, path: /^\/[A-Za-z0-9/._-]*$/, host: /^[A-Za-z0-9.:[\]-]+$/ };

// A bash script that resolves the host name, then sends one GET per target and Host header and
// prints the status line. Each result is one line: E16|resolve|<method>|<address or none>, and
// E16|probe|<label>|<host header>|<exit code>|<status line or error>.
export function probeScript(targets: readonly ProbeTarget[], hostname = HOST_NAME): string {
  for (const target of targets) {
    if (!SAFE.label.test(target.label)) throw new TypeError(`unsafe label ${target.label}`);
    if (!SAFE.path.test(target.path)) throw new TypeError(`unsafe path ${target.path}`);
    if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) throw new TypeError(`bad port ${target.port}`);
    for (const host of target.hosts) if (!SAFE.host.test(host)) throw new TypeError(`unsafe host header ${host}`);
  }
  if (!SAFE.host.test(hostname)) throw new TypeError(`unsafe host name ${hostname}`);
  const lines = [
    `H=${hostname}`,
    `T=""`,
    `if command -v timeout >/dev/null 2>&1; then T="timeout 8"; fi`,
    // How the name resolves: glibc's getent, else the hosts file, else busybox's DNS-only nslookup.
    `resolve() {`,
    `  if command -v getent >/dev/null 2>&1; then r=$(getent hosts "$H" 2>/dev/null); r=\${r%%[[:space:]]*}; echo "E16|resolve|getent|\${r:-none}"; return; fi`,
    `  r=$(grep -E "[[:space:]]$H([[:space:]]|$)" /etc/hosts 2>/dev/null | head -n 1); r=\${r%%[[:space:]]*}`,
    `  if [ -n "$r" ]; then echo "E16|resolve|hosts-file|$r"; return; fi`,
    `  if command -v nslookup >/dev/null 2>&1; then r=$(nslookup "$H" 2>/dev/null | sed -n '/^Name:/,$ s/^Address:[[:space:]]*//p' | head -n 1); echo "E16|resolve|nslookup|\${r:-none}"; return; fi`,
    `  echo "E16|resolve|none-available|unknown"`,
    `}`,
    `probe_one() {`,
    `  exec 3<>"/dev/tcp/$1/$2" || exit 3`,
    `  printf 'GET %s HTTP/1.1\\r\\nHost: %s\\r\\nUser-Agent: sandtable-e16\\r\\nConnection: close\\r\\n\\r\\n' "$3" "$4" >&3`,
    `  IFS= read -r -t 5 line <&3 || exit 4`,
    `  printf '%s\\n' "\${line%$'\\r'}"`,
    `}`,
    `export -f probe_one`,
    `probe() {`,
    `  res=$($T bash -c 'probe_one "$@"' probe "$H" "$2" "$3" "$4" 2>&1); code=$?`,
    `  res=\${res//$'\\n'/ }; res=\${res//|//}`,
    `  echo "E16|probe|$1|$4|$code|$res"`,
    `}`,
    `resolve`,
  ];
  for (const target of targets) for (const host of target.hosts) lines.push(`probe ${target.label} ${target.port} ${target.path} ${host}`);
  return `${lines.join("\n")}\n`;
}

export type Connect = "ok" | "refused" | "unresolved" | "unreachable" | "timeout" | "no-answer" | "error";

export interface ProbeLine {
  target: string;
  host: string;
  connect: Connect;
  status: number | null;
  detail: string;
}

export interface ProbeOutput {
  resolvedBy: string | null;
  // The address the name resolved to; null when it did not, "unknown" when nothing could say.
  resolved: string | null;
  lines: ProbeLine[];
}

function classify(code: number, detail: string): { connect: Connect; status: number | null } {
  if (code === 0) {
    const status = /^HTTP\/\d(?:\.\d)? (\d{3})/.exec(detail);
    return status?.[1] === undefined ? { connect: "error", status: null } : { connect: "ok", status: Number(status[1]) };
  }
  if (code === 4) return { connect: "no-answer", status: null };
  if (code === 124 || code === 137 || code === 143) return { connect: "timeout", status: null };
  if (/not known|resolv|no address|unknown host|nodename nor servname/i.test(detail)) return { connect: "unresolved", status: null };
  if (/refused/i.test(detail)) return { connect: "refused", status: null };
  if (/unreachable|no route/i.test(detail)) return { connect: "unreachable", status: null };
  if (/timed out/i.test(detail)) return { connect: "timeout", status: null };
  return { connect: "error", status: null };
}

export function parseProbeOutput(stdout: string): ProbeOutput {
  const output: ProbeOutput = { resolvedBy: null, resolved: null, lines: [] };
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("E16|")) continue;
    const parts = line.split("|");
    if (parts[1] === "resolve") {
      output.resolvedBy = parts[2] ?? null;
      const value = parts[3] ?? "none";
      output.resolved = value === "none" ? null : value;
    } else if (parts[1] === "probe") {
      const code = Number(parts[4]);
      const detail = parts.slice(5).join("|").trim();
      output.lines.push({ target: parts[2] ?? "", host: parts[3] ?? "", ...classify(Number.isInteger(code) ? code : -1, detail), detail });
    }
  }
  return output;
}

// The arguments of `docker run` for one probe: removed when done, never pulled, small, and named so
// it is plainly Sandtable's.
export function runArgs(options: { name: string; image: string; network: string | null; addHost: boolean; memoryMB: number; script: string }): string[] {
  return [
    "run",
    "--rm",
    "--pull",
    "never",
    "--name",
    options.name,
    "--memory",
    `${options.memoryMB}m`,
    ...(options.network === null ? [] : ["--network", options.network]),
    ...(options.addHost ? ["--add-host", HOST_GATEWAY] : []),
    "--entrypoint",
    "bash",
    options.image,
    "-c",
    options.script,
  ];
}

export function probeContainerName(network: string, run: string, variant: string): string {
  return `st-${network}-e16-${variant}-${run}`;
}

export interface EngineInfo {
  kind: string;
  desktop: boolean;
  platform: string | null;
  serverVersion: string | null;
  operatingSystem: string | null;
  osType: string | null;
  kernel: string | null;
  architecture: string | null;
  clientOs: string | null;
  clientArch: string | null;
  cpus: number | null;
  memoryMiB: number | null;
}

function field(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const numberOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

// The engine, from `docker version --format '{{json .}}'` and `docker info --format '{{json .}}'`.
// Only fields that describe the engine are kept: no names, contexts, or labels of the machine.
export function engineFrom(version: unknown, info: unknown): EngineInfo {
  const platform = textOf(field(version, "Server", "Platform", "Name"));
  const operatingSystem = textOf(field(info, "OperatingSystem"));
  const desktop = /docker desktop/i.test(operatingSystem ?? "") || /docker desktop/i.test(platform ?? "");
  const memory = numberOf(field(info, "MemTotal"));
  return {
    kind: desktop ? "Docker Desktop" : (platform ?? operatingSystem ?? "unknown"),
    desktop,
    platform,
    serverVersion: textOf(field(info, "ServerVersion")) ?? textOf(field(version, "Server", "Version")),
    operatingSystem,
    osType: textOf(field(info, "OSType")),
    kernel: textOf(field(info, "KernelVersion")),
    architecture: textOf(field(info, "Architecture")),
    clientOs: textOf(field(version, "Client", "Os")),
    clientArch: textOf(field(version, "Client", "Arch")),
    cpus: numberOf(field(info, "NCPU")),
    memoryMiB: memory === null ? null : Math.round(memory / 1024 / 1024),
  };
}

export function engineAnswer(engine: EngineInfo): string {
  const where = [
    engine.operatingSystem,
    engine.osType === null ? null : `${engine.osType} containers`,
    engine.kernel === null ? null : `kernel ${engine.kernel}`,
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    `The probes ran on ${engine.desktop ? "Docker Desktop" : `a Docker engine that is not Docker Desktop (${engine.kind})`}` +
    `${engine.platform === null ? "" : ` (${engine.platform})`}, engine ${engine.serverVersion ?? "of unknown version"}` +
    `${where === "" ? "" : `, ${where}`}, from a ${engine.clientOs ?? "?"}/${engine.clientArch ?? "?"} client` +
    `${engine.memoryMiB === null ? "" : `, with ${engine.memoryMiB} MiB for containers`}.` +
    (engine.desktop
      ? " So the other answers hold for Docker Desktop; on Linux's Docker Engine the name and the loopback ports behave differently, and A5 must be checked there too."
      : " So the other answers hold for this engine, not for Docker Desktop.")
  );
}

// From `docker inspect --format '{{json .NetworkSettings.Networks}}' <container>`: the networks' names.
export function networksOf(networks: unknown): string[] {
  return networks !== null && typeof networks === "object" && !Array.isArray(networks) ? Object.keys(networks).sort() : [];
}

export function portOf(url: string): number {
  const parsed = new URL(url);
  const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  if (!Number.isInteger(port) || port <= 0) throw new TypeError(`no port in ${url}`);
  return port;
}

// One probe container: where it ran, and what it saw or why it failed.
export interface Variant {
  id: string;
  // How a person would say where it ran, such as "the default bridge".
  where: string;
  addHost: boolean;
  output: ProbeOutput | null;
  failed: string | null;
}

function describeResolve(variant: Variant): string {
  if (variant.output === null) return `the probe failed (${variant.failed ?? "no reason given"})`;
  const reached = variant.output.lines.some((line) => line.connect !== "unresolved");
  if (variant.output.resolved !== null && variant.output.resolved !== "unknown") return `it resolved to ${variant.output.resolved}`;
  if (reached && variant.output.lines.length > 0) return "it resolved (connections got past name lookup)";
  return "it did not resolve";
}

function resolves(variant: Variant): boolean | null {
  if (variant.output === null) return null;
  if (variant.output.resolved !== null && variant.output.resolved !== "unknown") return true;
  if (variant.output.lines.length === 0) return null;
  return variant.output.lines.some((line) => line.connect !== "unresolved");
}

export function resolveAnswer(variants: readonly Variant[]): string {
  const parts = variants.map(
    (variant) => `From ${variant.where} ${variant.addHost ? `with --add-host ${HOST_GATEWAY}` : "without --add-host"}, ${describeResolve(variant)}.`,
  );
  const without = variants.filter((variant) => !variant.addHost).map(resolves);
  const withHost = variants.filter((variant) => variant.addHost).map(resolves);
  if (without.length > 0 && without.every((value) => value === true))
    parts.push(
      `So on this engine a service's container reaches the host by ${HOST_NAME} with no extra setting; A5 should still give its services extra_hosts "${HOST_GATEWAY}"${withHost.every((value) => value === true) ? ", which works here too," : ""} so the same Compose file holds on engines that do not define the name.`,
    );
  else if (withHost.length > 0 && withHost.every((value) => value === true))
    parts.push(`So A5 must give each service's container extra_hosts "${HOST_GATEWAY}": without it the name does not resolve on this engine.`);
  else parts.push(`So ${HOST_NAME} is not a way to reach the host on this engine, and A5 needs another address for it.`);
  return parts.join(" ");
}

function describeLine(line: ProbeLine): string {
  switch (line.connect) {
    case "ok":
      return `answered ${String(line.status)} to Host ${line.host}`;
    case "refused":
      return "refused the connection";
    case "unresolved":
      return `could not resolve ${HOST_NAME}`;
    case "unreachable":
      return "was unreachable";
    case "timeout":
      return "did not answer in time";
    case "no-answer":
      return `took the connection but sent nothing for Host ${line.host}`;
    default:
      return `failed (${line.detail.slice(0, 120)})`;
  }
}

// One target's answer: what each probe container saw, and what A5 does with it.
export function portAnswer(target: string, what: string, variants: readonly Variant[], loopbackHost: string | null): string {
  const parts: string[] = [];
  for (const variant of variants) {
    const where = `from ${variant.where} ${variant.addHost ? "with --add-host" : "without --add-host"}`;
    if (variant.output === null) {
      parts.push(`${where} the probe failed (${variant.failed ?? "no reason given"})`);
      continue;
    }
    const lines = variant.output.lines.filter((line) => line.target === target);
    parts.push(`${where} it ${lines.map(describeLine).join(" and ") || "was not probed"}`);
  }
  const all = variants.flatMap((variant) => variant.output?.lines.filter((line) => line.target === target) ?? []);
  const reached = all.filter((line) => line.connect === "ok");
  const byName = reached.filter((line) => line.host.startsWith(HOST_NAME));
  const byLoopback = loopbackHost === null ? [] : reached.filter((line) => line.host === loopbackHost);
  const refusedByName = byName.length > 0 && byName.every((line) => line.status === 403);
  const sentences = [`${what}: ${parts.join("; ")}.`];
  if (reached.length === 0)
    sentences.push(`So a container cannot reach ${what.toLowerCase()} through ${HOST_NAME} on this engine, and A5 needs another way to it.`);
  else if (refusedByName && byLoopback.some((line) => line.status !== 403))
    sentences.push(
      `So a container reaches the port, but the server refuses Host ${HOST_NAME}:<port> by design (it accepts only 127.0.0.1 and localhost against DNS rebinding): A5's services must send Host 127.0.0.1:<port>, or the server must also accept ${HOST_NAME} for requests that come from a container.`,
    );
  else sentences.push(`So A5's services can reach it at http://${HOST_NAME}:<port> as the probes did.`);
  return sentences.join(" ");
}
