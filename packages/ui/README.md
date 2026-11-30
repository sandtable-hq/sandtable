# @canton-workbench/ui

The UI kit: components on native elements, CSS modules, and SVG. Its only dependency is React, as a peer. Owned by workstream F.

## Use

Import the theme once at the root of the app, then the components:

```ts
import "@canton-workbench/ui/theme.css";
import { Button, StatusBadge, PlanView, NetworkView } from "@canton-workbench/ui";
```

The package exports its TypeScript sources. Vite compiles them in the app. Pure modules have their own entry points (`@canton-workbench/ui/plan`, `/status`, `/network-layout`), so code that runs under Node can import them without JSX or CSS.

## Components

| Component | What it is |
| --- | --- |
| `Button` | Native button. Variants `primary`, `secondary`, `ghost`, `warn` for disruptive actions, and `danger` for destructive ones. `busy` shows a spinner and blocks clicks |
| `Badge`, `StatusBadge`, `StatusGlyph` | A label in one tone. `StatusBadge` shows an observed status from PLAN.md section 7.3 with a shape, a word, and its meaning as the tooltip, so it never depends on color alone |
| `Dialog`, `ConfirmDialog` | Modal on the native `dialog` element. `ConfirmDialog` lists what an action interrupts or loses before it runs |
| `Table` | Native table with typed columns and optional row selection by click, Enter, or Space |
| `ToastProvider`, `useToast` | Notifications in one live region. Danger toasts stay until dismissed |
| `TextField`, `SelectField`, `CheckboxField`, `SegmentedControl` | Labeled native controls with hints and errors wired to `aria-describedby` |
| `Panel`, `Callout`, `VisuallyHidden` | A titled surface, a message in one tone, and text for screen readers only |
| `PlanView` | A plan's steps with their class (safe, disruptive, destructive), what each interrupts or loses, its state while running, the restart of the shared processes, and the memory estimate |
| `NetworkView` | SVG picture of the network: hubs in the middle, validators on rings, a line per link, and the status of each node. Nodes are buttons when `onSelect` is set |

The kit has no data fetching and knows nothing about the control API. Screens pass it plain props.

## Theme

`src/theme.css` defines every token as a CSS variable on `:root`, with `light-dark()` so one declaration covers both themes. The theme follows the operating system unless the root element has `data-theme="light"` or `data-theme="dark"`. Components use only these tokens.

Colors come in tones: `ok`, `busy`, `warn`, `danger`, `neutral`, `attention`, and `unknown`. Each tone has a foreground, a soft background, and a border. `unknown` is drawn dashed, because a failed read must never look like an absent node.

## Tests

The pure modules have `node:test` tests that run without a browser:

```sh
npm test -w packages/ui
```

`status.ts` covers the status list and presentation, `plan.ts` the plan sentences (restart, consequences, memory, durations), and `network-layout.ts` the node positions. `npx tsc -p packages/ui` type-checks the components on their own. The root `npm run typecheck` checks the pure modules and tests.

## Provisional

- `ObservedStatus` in `status.ts` and `StepClass` and `PlanStepState` in `plan.ts` mirror PLAN.md sections 7.3 to 7.5 until `packages/contracts` exists. Then they are imported from there and only the presentation stays here. The web app checks at compile time that its copies match (`apps/web/src/app/vocabulary.ts`).
- The network view lays out one SV and validators. Several hubs share the middle row, which is enough to show synchronizers but not to draw links between them. The canvas for drawing links is M4 work.
- No charts yet. They arrive with the traffic feature.
