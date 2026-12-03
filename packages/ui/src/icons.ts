// The kit's line icons, drawn in-house on a 16 by 16 grid with a 1.5 stroke. Pure data, so it is
// tested without a browser. `Icon` in Icon.tsx draws them.

export interface IconPart {
  /** Path data in a 16 by 16 box. */
  d: string;
  /** Filled instead of stroked, for small dots. */
  fill?: true;
}

const ICONS = {
  // Navigation
  network: [
    { d: "M8 2.25a1.75 1.75 0 1 1 0 3.5a1.75 1.75 0 1 1 0-3.5z" },
    { d: "M3.5 10.25a1.75 1.75 0 1 1 0 3.5a1.75 1.75 0 1 1 0-3.5z" },
    { d: "M12.5 10.25a1.75 1.75 0 1 1 0 3.5a1.75 1.75 0 1 1 0-3.5z" },
    { d: "M7.1 5.5L4.4 10.5M8.9 5.5l2.7 5M5.25 12h5.5" },
  ],
  deploy: [{ d: "M8 1.75l5.5 3v6.5l-5.5 3l-5.5-3v-6.5zM2.75 4.9L8 7.75l5.25-2.85M8 7.75v6.5" }],
  ledger: [
    {
      d: "M4.25 1.75h7.5a1.5 1.5 0 0 1 1.5 1.5v9.5a1.5 1.5 0 0 1-1.5 1.5h-7.5a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5zM5.75 5.25h4.5M5.75 8h4.5M5.75 10.75h2.5",
    },
  ],
  topology: [{ d: "M8 1.75l6 3.25l-6 3.25l-6-3.25zM2 8.25l6 3.25l6-3.25M2 11.25l6 3.25l6-3.25" }],
  // A gauge: what a member has spent of its traffic.
  traffic: [{ d: "M2.25 11.5a5.75 5.75 0 0 1 11.5 0M8 11.5l2.75-3.75M2.25 13.75h11.5" }],
  // A plug with its cord: connecting an application to the network.
  plug: [{ d: "M6 1.75v3M10 1.75v3M3.75 4.75h8.5v2a4.25 4.25 0 0 1-8.5 0zM8 11v3.25" }],
  // A window with its title bar and content: an app's own UI.
  apps: [
    {
      d: "M3.75 2.25h8.5a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-8.5a1.5 1.5 0 0 1 1.5-1.5zM2.25 5.5h11.5M5 8.5h6M5 11h3.5",
    },
  ],
  permissions: [{ d: "M8 1.75l5 1.75v4c0 3.1-2.1 5.5-5 6.75c-2.9-1.25-5-3.65-5-6.75v-4zM5.75 8l1.5 1.5l3-3" }],
  // Three steps joined by their paths: a workflow, the steps of a designed process.
  workflow: [
    {
      d: "M2.25 3.75a1 1 0 0 1 1-1h2.5a1 1 0 0 1 1 1v1.5a1 1 0 0 1-1 1h-2.5a1 1 0 0 1-1-1zM9.25 3.75a1 1 0 0 1 1-1h2.5a1 1 0 0 1 1 1v1.5a1 1 0 0 1-1 1h-2.5a1 1 0 0 1-1-1zM5.75 10.75a1 1 0 0 1 1-1h2.5a1 1 0 0 1 1 1v1.5a1 1 0 0 1-1 1h-2.5a1 1 0 0 1-1-1zM6.75 4.5h2.5M4.5 6.25v2.5a1.25 1.25 0 0 0 1.25 1.25M11.5 6.25v2.5a1.25 1.25 0 0 1-1.25 1.25",
    },
  ],
  // An open book: a guide beside the screens.
  book: [{ d: "M8 4.25C6.5 3.05 4.5 2.5 2.25 2.75v9.5c2.25-.25 4.25.3 5.75 1.5c1.5-1.2 3.5-1.75 5.75-1.5v-9.5C11.5 2.5 9.5 3.05 8 4.25zM8 4.25v9.5" }],
  kit: [
    {
      d: "M2.25 3.25a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1zM8.75 3.25a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1zM2.25 9.75a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1zM11.25 8.75v5M8.75 11.25h5",
    },
  ],
  // Theme
  sun: [
    { d: "M8 5a3 3 0 1 1 0 6a3 3 0 1 1 0-6z" },
    { d: "M8 1.25v1.5M8 13.25v1.5M1.25 8h1.5M13.25 8h1.5M3.2 3.2l1.07 1.07M11.73 11.73l1.07 1.07M3.2 12.8l1.07-1.07M11.73 4.27l1.07-1.07" },
  ],
  moon: [{ d: "M13.5 9.6A5.75 5.75 0 1 1 6.4 2.5a4.6 4.6 0 0 0 7.1 7.1z" }],
  monitor: [
    { d: "M3 2.5h10a1.25 1.25 0 0 1 1.25 1.25v6.5A1.25 1.25 0 0 1 13 11.5H3a1.25 1.25 0 0 1-1.25-1.25v-6.5A1.25 1.25 0 0 1 3 2.5zM5.5 14h5M8 11.5V14" },
  ],
  // Actions
  copy: [
    {
      d: "M6.75 5.25h6a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5zM10.75 5.25v-2a1.5 1.5 0 0 0-1.5-1.5h-6a1.5 1.5 0 0 0-1.5 1.5v6a1.5 1.5 0 0 0 1.5 1.5h2",
    },
  ],
  check: [{ d: "M3.25 8.5l3 3l6.5-7" }],
  "chevron-down": [{ d: "M4 6l4 4l4-4" }],
  "chevron-up": [{ d: "M4 10l4-4l4 4" }],
  "chevron-right": [{ d: "M6 4l4 4l-4 4" }],
  "chevron-left": [{ d: "M10 4l-4 4l4 4" }],
  external: [{ d: "M9.25 2.25h4.5v4.5M13.75 2.25l-6.5 6.5M12.25 9.5v3a1.25 1.25 0 0 1-1.25 1.25H3.5a1.25 1.25 0 0 1-1.25-1.25V5A1.25 1.25 0 0 1 3.5 3.75h3" }],
  plus: [{ d: "M8 3v10M3 8h10" }],
  minus: [{ d: "M3 8h10" }],
  // Four corners around the middle: fit the picture in view.
  fit: [{ d: "M2.75 6V2.75H6M10 2.75h3.25V6M13.25 10v3.25H10M6 13.25H2.75V10" }],
  x: [{ d: "M4 4l8 8M12 4l-8 8" }],
  refresh: [{ d: "M13.25 8a5.25 5.25 0 1 1-1.54-3.71M13.25 2v3.25H10" }],
  search: [{ d: "M7 2.5a4.5 4.5 0 1 1 0 9a4.5 4.5 0 1 1 0-9zM10.25 10.25L13.75 13.75" }],
  more: [
    { d: "M3.5 6.9a1.1 1.1 0 1 1 0 2.2a1.1 1.1 0 1 1 0-2.2z", fill: true },
    { d: "M8 6.9a1.1 1.1 0 1 1 0 2.2a1.1 1.1 0 1 1 0-2.2z", fill: true },
    { d: "M12.5 6.9a1.1 1.1 0 1 1 0 2.2a1.1 1.1 0 1 1 0-2.2z", fill: true },
  ],
  filter: [{ d: "M2.25 3h11.5l-4.5 5.5v4.75l-2.5-1.25v-3.5z" }],
  play: [{ d: "M5 3.25l7.5 4.75l-7.5 4.75z" }],
  pause: [{ d: "M5.5 3.25v9.5M10.5 3.25v9.5" }],
  trash: [{ d: "M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4 4.25l.75 9.25a1 1 0 0 0 1 .75h4.5a1 1 0 0 0 1-.75L12 4.25M6.75 7v4.5M9.25 7v4.5" }],
  menu: [{ d: "M2.5 4.25h11M2.5 8h11M2.5 11.75h11" }],
  terminal: [
    {
      d: "M3 2.5h10a1.25 1.25 0 0 1 1.25 1.25v8.5A1.25 1.25 0 0 1 13 13.5H3a1.25 1.25 0 0 1-1.25-1.25v-8.5A1.25 1.25 0 0 1 3 2.5zM4.75 6l2 2l-2 2M8.25 10.25h3",
    },
  ],
  key: [{ d: "M5.5 7.5a3 3 0 1 1 0 6a3 3 0 1 1 0-6zM7.6 8.4L13.25 2.75M11 5l1.75 1.75M12.5 3.5l1.25 1.25" }],
  // Two arrows passing each other: something moved from one place to another, such as a reassignment.
  transfer: [{ d: "M2.75 5.25h10.5M10.5 2.5l2.75 2.75L10.5 8M13.25 10.75H2.75M5.5 8l-2.75 2.75L5.5 13.5" }],
  // A bolt: a choice exercised on a contract.
  bolt: [{ d: "M9.25 1.75L3.75 9h4l-1 5.25L12.25 7h-4z" }],
  // A flag on its pole: where a workflow ends.
  flag: [{ d: "M3.75 14.25V2.25M3.75 2.75h8.5l-2 3l2 3h-8.5" }],
  // An open eye: who sees something.
  eye: [{ d: "M1.75 8s2.25-4.25 6.25-4.25S14.25 8 14.25 8s-2.25 4.25-6.25 4.25S1.75 8 1.75 8zM8 6.25a1.75 1.75 0 1 1 0 3.5a1.75 1.75 0 1 1 0-3.5z" }],
  // A contract with an arrow into it: a contract handed in with a command, disclosed by another app.
  "contract-in": [
    {
      d: "M4.25 1.75h4.5l3 3v8a1.5 1.5 0 0 1-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5zM8.75 1.75v3h3M1.75 9.5h6M5.75 7.25L8 9.5l-2.25 2.25",
    },
  ],
  // A clock: waiting for someone.
  clock: [{ d: "M8 1.75a6.25 6.25 0 1 1 0 12.5a6.25 6.25 0 1 1 0-12.5zM8 4.75V8l2.25 1.5" }],
  // Feedback
  alert: [
    { d: "M7.13 2.5a1 1 0 0 1 1.74 0l5.4 9.5a1 1 0 0 1-.87 1.5H2.6a1 1 0 0 1-.87-1.5zM8 6.25v3" },
    { d: "M8 10.6a.85.85 0 1 1 0 1.7a.85.85 0 1 1 0-1.7z", fill: true },
  ],
  info: [{ d: "M8 1.75a6.25 6.25 0 1 1 0 12.5a6.25 6.25 0 1 1 0-12.5zM8 7.25v4" }, { d: "M8 4.4a.85.85 0 1 1 0 1.7a.85.85 0 1 1 0-1.7z", fill: true }],
  "check-circle": [{ d: "M8 1.75a6.25 6.25 0 1 1 0 12.5a6.25 6.25 0 1 1 0-12.5zM5.4 8.2l1.8 1.8l3.4-3.7" }],
  "x-circle": [{ d: "M8 1.75a6.25 6.25 0 1 1 0 12.5a6.25 6.25 0 1 1 0-12.5zM6 6l4 4M10 6l-4 4" }],
  offline: [{ d: "M8 5.75a2.25 2.25 0 1 1 0 4.5a2.25 2.25 0 1 1 0-4.5zM1.75 8h2.5M11.75 8h2.5M2.75 2.75l10.5 10.5" }],
} satisfies Record<string, readonly IconPart[]>;

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export function iconParts(name: IconName): readonly IconPart[] {
  return ICONS[name];
}

export function isIconName(value: unknown): value is IconName {
  return typeof value === "string" && Object.hasOwn(ICONS, value);
}
