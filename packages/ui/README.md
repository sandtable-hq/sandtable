# @sandtable/ui

The UI kit: components on native elements, CSS modules, and SVG. It depends on React, as a peer, on `@sandtable/model` for the vocabularies it presents, and on `@sandtable/markdown` for the tree `Markdown` renders. Owned by workstream F.

## Use

Import the theme once at the root of the app, then the components:

```ts
import "@sandtable/ui/theme.css";
import { Button, StatusBadge, PlanView, NetworkView } from "@sandtable/ui";
```

The package exports its TypeScript sources. Vite compiles them in the app. Pure modules have their own entry points (`@sandtable/ui/plan`, `/status`, `/memory`, `/network-layout`, `/flow-layout`, `/roles`, `/icons`, `/format`), so code that runs under Node can import them without JSX or CSS.

[DESIGN.md](DESIGN.md) is the design guide: the principles, what each token is for, which component to use when, how a page is built, and the checklist for restyling a feature screen. The gallery at `/kit` in the web app's dev server shows every component in every variant and state.

## What comes from the model

The vocabularies are the model's: `OBSERVED_STATUSES`, `UNIT_STATUSES`, `HOST_STATUSES`, `UNIT_ACTIVITIES`, `STEP_CLASSES`, `PLAN_STEP_STATES`, and the types `ObservedStatus`, `UnitActivity`, `StepClass`, `PlanStepState`, `UnitKindName`, `MemoryEstimate`, `MemoryUse`, and `PlanRestart`. The kit imports them and does not re-export them: import them from `@sandtable/model`. The kit adds only how each is shown: a word, a tone, a shape, and what it means. A model `PlanStep` is a `PlanViewStep`, and a model `PlanRestart` is a `SharedRestart`, so screens pass them as they are.

## Components

| Component | What it is |
| --- | --- |
| `Icon` | One of the kit's 46 line icons, drawn in-house on a 16px grid (`ICON_NAMES`, `isIconName`). Decorative unless given a `label` |
| `Button`, `IconButton`, `ButtonLink`, `Spinner` | Native buttons, and a real link drawn as one. Variants `primary`, `secondary`, `ghost`, `warn` (soft amber) for disruptive actions, and `danger` (solid red) for destructive ones; sizes `sm`, `md`, `lg`; `icon` and `iconEnd` take an icon name or a node; `busy` shows a spinner and blocks clicks. `IconButton` needs a `label`, which is its accessible name and tooltip, and has an `xs` size for inside a chip |
| `Badge`, `StatusBadge`, `ActivityBadge`, `StatusGlyph` | A soft pill in one tone, with an optional status shape or line icon. `StatusBadge` shows an observed status from PLAN.md section 7.3 with a shape, a word, and its meaning as the tooltip, so it never depends on color alone. Its `activity` prop adds an `ActivityBadge`, such as `restarting`, next to the status the unit keeps |
| `PageHeader` | The top of a screen: the page's h1, a description, meta facts, actions, an optional badge, and tabs |
| `Tabs` | The views of a screen as an underlined row of links (`aria-current`), with counts and disabled items |
| `Card`, `Panel` | A white surface with an optional header (title, description, actions), a body, and a footer. `flush` lets a table or canvas fill it. `Panel` is a `Card` with a required title, kept for existing screens |
| `KeyValue` | Labeled values on a description list, in `columns`, `stacked`, or `inline` layout |
| `Table` | Native table with typed columns, a sticky header (`maxHeight`), `numeric` columns, columns with a least width, top alignment, or that give way when the table is narrow, loading rows, an empty state, and optional row selection by click, Enter, or Space |
| `Id`, `CopyButton` | An id cut in the middle with the whole value one copy away, and a button that copies and confirms |
| `Meter` | A bar for a reading against a limit, such as memory against what Docker has, with an optional projected value drawn striped. It turns amber above 85% |
| `Markdown` | A Markdown document from the tree `@sandtable/markdown` parses, without a wrapper element: headings, paragraphs, lists, code blocks with a copy button, tables, quotes, and callouts. Every string is text. `renderLink` decides what a link does (by default http, https, and mailto open in a new tab and anything else is text), `renderHeading` draws headings, `idPrefix` keeps heading ids apart, and `classNames` replaces the kit's classes part by part, as the docs site does |
| `Callout`, `EmptyState`, `Skeleton`, `Tooltip`, `VisuallyHidden` | A message in one tone with an icon per tone (unknown and busy keep their status shapes); nothing to show yet; placeholders while loading; a description on hover and focus; text for screen readers only |
| `Dialog`, `ConfirmDialog` | Modal on the native `dialog` element. `ConfirmDialog` lists what an action interrupts or loses before it runs |
| `ToastProvider`, `useToast`, `useOptionalToast` | Notifications in one live region. Danger toasts stay until dismissed |
| `TextField`, `TextareaField`, `SelectField`, `CheckboxField`, `SwitchField`, `RadioGroup`, `SegmentedControl` | Labeled native controls, custom-styled, with hints and errors wired to `aria-describedby`. `SelectField` takes option groups. `SegmentedControl` takes icons and has an icon-only mode |
| `FieldRow`, `FileDrop` | Fields side by side with buttons level with their controls; a native file input stretched over a drop target |
| `Statement` | What an action does, said before it runs, in a quiet well |
| `PlanView` | A plan's steps on a rail, with their class (safe, disruptive, destructive), what each interrupts or loses, its state while running, why a step failed or is uncertain, the restart of the shared processes, and the memory estimate. `foldDone` folds runs of done steps into one line that opens in place |
| `NetworkView` | SVG picture of the network on a dot grid: hubs in the middle, validators on rings, a line per link, and light nodes with a status ring, shape, and words. A departed node is drawn faded. A node's `label` may differ from its `id`, so a departed instance and the unit that replaced it can share a name. Nodes are buttons when `onSelect` is set. Pans and zooms with a pinch (or the wheel with Control), a drag, the keyboard, and its zoom buttons, and fits the network until someone moves the view. A plain wheel scrolls the page |
| `WorkflowBoard` | SVG board of a workflow, laid out from left to right by `layoutFlow`: a card per step with a bar in the color of the role that acts, an icon for what it does (create or exercise), the action in monospace, and counts of its conditions, its legs, what comes in disclosed, and who is expected to see it; outcomes as pills, in the ok tone for success; links dashed for the ways out of the main path. Given a run, each step shows a state pill (done, waiting, unknown), steps not reached fade, the path taken turns green, and a difference from the spec is a danger pill. Pans and zooms like `NetworkView`, with the same hook |
| `WorkflowMatrix` | Who sees what: a row per role, a column per step or sub-action, grouped under its step. A filled dot in the role's color where it acts, a ring where it sees, a dash where it does not, and a danger cell where a run differs from the spec. Column headers select a step |
| `RoleBadge` | A workflow role: a dot in its color, its name, and the party that plays it |

The kit has no data fetching and knows nothing about the control API. Screens pass it plain props.

## Statuses

Every status of the model has a presentation. `departed` is a struck ring: removed, with its license and party hostings still on the synchronizer. `unknown` is a dashed ring in its own tone, so a failed read never looks like `absent` or `departed`. The statuses the model lists for units look different from each other, and so do the ones it lists for hosts; only the busy statuses share the spinner, and their words tell them apart. `toObservedStatus` turns anything unrecognized into `unknown`, never `absent`.

## Theme

`src/theme.css` defines every token as a CSS variable. Colors are plain values: the light ones on `:root`, the dark ones in two equal blocks, one for a system in dark mode and one for `data-theme="dark"`. The theme follows the operating system unless the root element has `data-theme="light"` or `data-theme="dark"`. Plain values, rather than `light-dark()`, also work in SVG paint, where `light-dark()` follows the system's scheme instead of the page's. Components use only these tokens; DESIGN.md says what each is for.

Colors come in tones: `ok`, `busy`, `warn`, `danger`, `neutral`, `attention`, and `unknown`. Each tone has a foreground, a soft background, and a border. `unknown` is drawn dashed, because a failed read must never look like an absent node.

Roles have colors of their own, `--st-role-1` to `--st-role-6`, each with a soft fill and a border, for telling a workflow's roles apart. They are marks only, with the role's name always beside them, and never stand for a status.

## Tests

The pure modules have `node:test` tests that run without a browser:

```sh
npm test -w packages/ui
```

`status.ts` covers the presentation of every status and activity in the model, `plan.ts` the plan sentences (restart, consequences, memory, durations) and the folding of done steps, `memory.ts` the memory figures, `network-layout.ts` the node positions, `view-box.ts` the pan and zoom that `use-viewport.tsx` drives for both pictures (zoom at a point, pan, limits, fit, wheel deltas, keys), `flow-layout.ts` the workflow board's columns, order, and loops, `roles.ts` the role colors, `format.ts` the middle truncation of ids, and the icon set its own shape. `theme.test.ts` reads `theme.css`: the two dark blocks must be equal, every light color needs a dark value, and text, tones, buttons, focus, control outlines, and role colors must meet WCAG AA contrast in both themes. `npx tsc -p packages/ui` type-checks the components on their own. The root `npm run typecheck` checks the pure modules and tests.

## Not done yet

- The network view lays out one SV and validators. Several hubs share the middle row, which is enough to show synchronizers but not to draw links between them. The canvas for drawing links is M4 work.
- No charts yet. They arrive with the traffic feature.
