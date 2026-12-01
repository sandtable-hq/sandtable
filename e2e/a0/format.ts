// Small text helpers for what `npm run a0` prints and writes: durations, sizes, aligned columns, and
// Markdown tables.

const GIB = 1024 ** 3;

// "45 min", "1 h", "4 h 10 min". Estimates are whole minutes.
export function minutes(total: number): string {
  const rounded = Math.max(0, Math.round(total));
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

// A measured duration: "40 s", "12 min", "1 h 5 min".
export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return minutes(seconds / 60);
}

// Memory in MiB as GiB with one decimal: "4.7 GiB".
export function gibFromMiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GiB`;
}

// Bytes as GiB with one decimal, or MiB below one GiB: "10.4 GiB", "312 MiB".
export function size(bytes: number): string {
  if (Math.abs(bytes) >= GIB) return `${(bytes / GIB).toFixed(1)} GiB`;
  return `${Math.round(bytes / 1024 ** 2)} MiB`;
}

// Rows with columns padded to the widest cell. The last column is not padded.
export function columns(rows: readonly (readonly string[])[], indent = "  "): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, index) => (widths[index] = Math.max(widths[index] ?? 0, cell.length)));
  return rows.map(
    (row) =>
      indent +
      row
        .map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0)))
        .join("  ")
        .trimEnd(),
  );
}

// A cell of a Markdown pipe table: no line breaks, and pipes escaped.
export function cell(text: string): string {
  return (
    text
      .replace(/\r?\n+/g, " ")
      .replace(/\|/g, "\\|")
      .trim() || " "
  );
}

export function markdownTable(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [`| ${header.map(cell).join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)];
}

// Sizes as Docker prints them: decimal units ("13.84GB", "203.2MB", "0B") and binary ones ("520.8MiB").
// Null when the text is not a size.
export function parseSize(text: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([KMGTP]?i?B|kB)\s*$/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = (match[2] ?? "B").toLowerCase();
  const decimal: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, pb: 1e15 };
  const binary: Record<string, number> = { kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4, pib: 1024 ** 5 };
  const factor = decimal[unit] ?? binary[unit];
  return factor === undefined ? null : Math.round(value * factor);
}
