// The images a network of the stack runs, read from the cached upstream files: the services of
// upstream LocalNet's compose.yaml in the `sv` profile, the only one the shared layout starts
// (layouts/shared/src/render.ts), with the variables of its compose.env resolved and IMAGE_TAG set to
// the stack's Splice version, as the layout sets it.

// "${NAME:-default}" and "${NAME}" in a value, from `vars`, then the default.
export function substitute(value: string, vars: Readonly<Record<string, string>>): string {
  return value.replace(/\$\{([A-Z0-9_]+)(?::?-([^}]*))?\}/g, (_, name: string, fallback: string | undefined) => vars[name] ?? fallback ?? "");
}

// compose.env lines: NAME=value, with "# comments" and ${NAME:-default} resolved against what came before.
export function parseEnvFile(text: string, given: Readonly<Record<string, string>> = {}): Record<string, string> {
  const vars: Record<string, string> = { ...given };
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!match?.[1] || line.startsWith("#")) continue;
    if (given[match[1]] !== undefined) continue;
    vars[match[1]] = substitute((match[2] ?? "").replace(/^["']|["']$/g, ""), vars);
  }
  return vars;
}

// The image of every service in a profile, from a compose file laid out as upstream's is: services at
// two spaces, their keys at four, list items at six, or a profile list written inline.
export function profileImages(composeYaml: string, profile: string, vars: Readonly<Record<string, string>>): string[] {
  const images = new Set<string>();
  let inServices = false;
  let image: string | null = null;
  let profiles: string[] = [];
  let inProfiles = false;
  const flush = (): void => {
    if (image !== null && profiles.includes(profile)) images.add(substitute(image, vars));
    image = null;
    profiles = [];
    inProfiles = false;
  };
  for (const line of composeYaml.split("\n")) {
    if (/^\S/.test(line)) {
      flush();
      inServices = /^services:\s*$/.test(line);
      continue;
    }
    if (!inServices) continue;
    if (/^ {2}[^\s#][^:]*:\s*$/.test(line)) {
      flush();
      continue;
    }
    const key = /^ {4}([a-z_]+):\s*(.*)$/.exec(line);
    if (key) {
      inProfiles = key[1] === "profiles";
      const inline = inProfiles ? /^\[(.*)\]$/.exec((key[2] ?? "").trim()) : null;
      if (inline?.[1] !== undefined) profiles.push(...inline[1].split(",").map((entry) => entry.trim().replace(/^["']|["']$/g, "")));
      if (key[1] === "image") image = (key[2] ?? "").trim().replace(/^["']|["']$/g, "");
      continue;
    }
    const item = /^ {6}-\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (inProfiles && item?.[1]) profiles.push(item[1]);
  }
  flush();
  return [...images].sort();
}

// Sizes on disk of the stack's images, measured on the reference machine with `docker image inspect`
// (2026-12-01), by the last part of the repository name. For a missing image, what pulling it adds.
const KNOWN_MB: Readonly<Record<string, number>> = {
  canton: 1060,
  "splice-app": 1710,
  postgres: 500,
  "nginx-unprivileged": 15,
  "sv-web-ui": 25,
  "scan-web-ui": 25,
  "wallet-web-ui": 25,
  busybox: 5,
};

export function knownSizeMB(reference: string): number | null {
  const repository = reference.split("@")[0]?.split(":")[0] ?? reference;
  const name = repository.split("/").pop() ?? repository;
  return KNOWN_MB[name] ?? null;
}

// Where an image is pulled from: its registry host, or Docker Hub.
export function registryOf(reference: string): string {
  const first = reference.split("/")[0] ?? "";
  return reference.includes("/") && /[.:]/.test(first) ? first : "Docker Hub";
}
