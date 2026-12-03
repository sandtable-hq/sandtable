# Sandtable design guide

How Sandtable looks and why, the tokens and components that make it, and the checklist for restyling a feature screen. The gallery at `/kit` (development only) shows every component named here in every variant and state. Open it in both themes while you work.

## Principles

1. **Calm.** A light cool-gray canvas, white cards, hairline borders, soft shadows. Color is for meaning: one accent for the primary action, the current place, and focus, and tones for status. Nothing else is colored.
2. **Air over boxes.** Space separates things before borders do. A card holds a section; inside it, use spacing, a rule, or a key-value list, not another card. A callout inside a card is fine, because it means something.
3. **One clear action.** A screen or a dialog has at most one primary button. Everything else is secondary or ghost.
4. **Say what is true.** A status is a shape, a word, and its meaning, never color alone. A failed read is unknown, never absent or empty. Anything that interrupts or deletes says what, before it runs (PLAN.md sections 6.8, 7.3 to 7.5).
5. **Same structure in both themes.** Dark mode is the same layout with a deep slate canvas and slightly raised surfaces. Use tokens only, and it follows.
6. **Quiet motion.** 120 to 180 ms, ease-out, for hover, open, and enter. Nothing moves under `prefers-reduced-motion`.

## Tokens

Every value lives in `src/theme.css` as a CSS variable. Components and screens use only these; no hex colors or pixel font sizes in feature CSS. Colors are plain values per theme, so they work in SVG too. `theme.test.ts` checks that both themes define the same colors and that text and controls meet WCAG AA.

### Color

| Token | For |
| --- | --- |
| `--st-color-bg` | The canvas behind everything |
| `--st-color-surface` | Cards, the sidebar, tables, inputs |
| `--st-color-surface-raised` | Dialogs, toasts, the selected segment |
| `--st-color-surface-sunken` | Wells inside a card: card footers, log boxes, code examples, disabled inputs |
| `--st-color-surface-hover` | A hovered row, nav item, or ghost button |
| `--st-color-surface-active` | A pressed button; tracks of meters and segmented controls |
| `--st-color-border` | Hairlines: card edges, table rules, dividers |
| `--st-color-border-strong` | Outlines of buttons and text inputs |
| `--st-color-border-control` | Checkboxes, radios, the off switch, hovered inputs (3:1 against surfaces) |
| `--st-color-text` | Titles, values, body text |
| `--st-color-text-muted` | Descriptions, labels, hints, table headers |
| `--st-color-text-faint` | Sidebar section headings, placeholders. Still 4.5:1, but use it sparingly |
| `--st-color-accent` | The primary button's fill, selection rings, meters |
| `--st-color-accent-hover` | The primary button on hover |
| `--st-color-accent-soft` | The current nav item, a selected row |
| `--st-color-accent-text` | Links and text on `accent-soft` |
| `--st-color-accent-contrast` | Text on `accent` |
| `--st-color-focus`, `--st-color-focus-ring` | The focus outline, and the soft ring around a focused input |
| `--st-color-danger-solid` (`-hover`, `-text`) | The destructive button |
| `--st-color-warn-solid` (`-hover`, `-text`) | A meter above its warning share |
| `--st-color-grid-dot`, `--st-color-skeleton`, `--st-color-skeleton-shine`, `--st-color-shadow` | The network canvas, loading placeholders, the node shadow |

### Tones

Each tone has `--st-tone-<tone>-fg` (text, dots, icons), `-bg` (soft fill), and `-border`. Components read them through `tones.module.css`, which sets `--fg`, `--bg`, and `--border` on an element.

| Tone | Means | Examples |
| --- | --- | --- |
| `ok` | Healthy, finished, safe | running, done, safe step, fits in memory |
| `busy` | Something is happening now | creating, joining, restarting, running step |
| `warn` | Works, but look; or interrupts | degraded, disruptive step, no auth |
| `danger` | Broken, or deletes | failed, interrupted, destructive step |
| `neutral` | A plain fact | stopped, pending, absent, layout |
| `attention` | Outside Sandtable's plan | orphaned, stray, uncertain, mock data |
| `unknown` | Could not be read | unknown status, memory unknown. Drawn dashed |

### Roles

`--st-role-1` to `--st-role-6`, each with `-soft` and `-border`, tell a workflow's roles apart: the buyer is blue wherever the buyer appears, on the board, in the matrix, and in its badge. `roleSlots` gives each role the next color in the order the workflow lists them, and `roleStyle` sets `--role`, `--role-soft`, and `--role-border` on an element. A seventh role is neutral: the colors never repeat. They are identity, not status: a role's color marks a dot, a bar, or a ring, and its name is always written next to it, in the text colors. The order was checked for color-vision deficiency on neighboring pairs in both themes; `theme.test.ts` checks each mark at 3:1 and the text on each soft fill at 4.5:1.

### Type

The system font (`--st-font-sans`, SF Pro on macOS), nothing downloaded. `--st-font-mono` for ids, offsets, hashes, ports, and code. Numbers that line up use `font-variant-numeric: tabular-nums` (tables do it for `numeric` columns).

| Token | Size | Use |
| --- | --- | --- |
| `--st-text-2xl` | 24px | The page title, semibold, `--st-tracking-title` |
| `--st-text-xl` | 20px | A hero title, such as the no-token page |
| `--st-text-lg` | 16px | Section titles in the gallery, dialog and plan titles |
| (15px) | 15px | Card titles: `0.9375rem`, semibold, `--st-tracking-tight` |
| `--st-text-md` | 14px | Body, controls, table cells. Line height `--st-leading` (1.5) |
| `--st-text-sm` | 13px | Labels, hints, secondary lines |
| `--st-text-xs` | 12px | Table headers, badges, small print |

Weights: `--st-weight-regular` (400), `--st-weight-medium` (500) for labels, buttons, and nav, `--st-weight-semibold` (600) for titles. Nothing bolder, and no uppercase labels.

### Space, shape, elevation, motion

- **Space**: `--st-space-1` to `--st-space-8` are 4, 8, 12, 16, 24, 32, 40, 48 px. Cards pad 20px at the sides; pages pad `--st-page-padding` (32px, 16px under 900px).
- **Radius**: `--st-radius-sm` 6px (small chips), `--st-radius-md` 8px (controls, callouts), `--st-radius-lg` 12px (cards, tables), `--st-radius-xl` 16px (dialogs), `--st-radius-pill` (badges).
- **Controls**: `--st-control-xs` 18px (a button inside a chip), `--st-control-sm` 28px, `--st-control-md` 32px, `--st-control-lg` 40px tall. `--st-field-label-offset` is the distance from the top of a field to the top of its control; `FieldRow` uses it, and so can an odd layout that must line up with a control.
- **Elevation**: `--st-shadow-xs` buttons and inputs, `--st-shadow-sm` cards, `--st-shadow-md` toasts, menus, tooltips, `--st-shadow-lg` dialogs.
- **Motion**: `--st-duration-fast` 120ms (hover, color), `--st-duration-base` 160ms, `--st-duration-slow` 180ms (enter, open), `--st-ease`. The theme turns animation off under reduced motion.
- **Layout**: `--st-sidebar-width` 240px, `--st-content-max` 1280px. The shell applies both; screens do not.

## Components

Import from `@sandtable/ui`. Every component takes `className` for layout tweaks (margins, grid placement), not for restyling.

### Structure

| Component | Use it for | Not for |
| --- | --- | --- |
| `PageHeader` | The top of every screen: `title` (the page's only h1), a one-line `description`, `meta` facts, `actions` at the right, `tabs` below, an optional `badge` next to the title | Section titles inside the page |
| `Tabs` | The views of one screen, each its own address. Pass `href` so a view opens in a new tab; `onSelect` navigates on a plain click. Optional `count`. On a narrow screen the row scrolls sideways and keeps the current view's tab in sight | Switching content that is not a view. Use `SegmentedControl` |
| `Card` | A section: `title`, `description`, `actions`, body, `footer`. `flush` for a table, list, or canvas that fills it | Wrapping a single callout or another card |
| `Panel` | The older name, a `Card` whose title is required. Existing screens keep working; new code uses `Card` | |
| `KeyValue` | Labeled facts. `columns` in a detail card, `stacked` for a summary, `inline` for facts under a title | Tabular data with more than one record. Use `Table` |
| `Table` | Records. Typed `columns` with `numeric` for numbers; `onRowSelect` and `selectedKey` for selectable rows; `loading` for placeholder rows; `empty` for a real empty answer; `maxHeight` for a scroll area with a sticky header; `dropWhenNarrow` on a column whose facts are also shown elsewhere, so it gives way below 720px instead of making every row wrap; `minWidth` on a column of ids or names, so a narrow table scrolls instead of squeezing them; `verticalAlign: "top"` for cells of several lines that should line up as rows. Inside a `flush` card it loses its own frame | |
| `Markdown` | Text someone wrote in Markdown, such as an example's guide: pass the blocks from `parseMarkdown` and a `renderLink` that says where its links go. Inside a panel or a card it keeps the body size, with calm headings and code in wells | Text Sandtable writes itself. Use the components |
| `EmptyState` | Nothing to show yet: an `icon`, what would be here, why it is empty, the one action that fills it. `compact` inside cards and tables | A failed read. That is unknown: use `Callout tone="unknown"` |

### Actions

| Component | Use it for |
| --- | --- |
| `Button` | `primary` for the one main action, `secondary` for the rest, `ghost` for quiet actions in headers and toolbars, `warn` (soft amber) for disruptive actions, `danger` (solid red) for destructive ones. `size` `sm`, `md`, `lg`; `icon` and `iconEnd` take an icon name; `busy` shows a spinner and blocks clicks |
| `IconButton` | An action with only an icon, such as close, refresh, more. `label` is required: it is the accessible name and the tooltip. `size="xs"` is round and 18px, in the color of what holds it, for an action inside a chip or a badge, such as revoking a right |
| `ButtonLink` | A real link drawn as a button (usually `ghost`, `sm`), for an action that goes to another view, so it opens in a new tab like any link. `onNavigate` takes a plain click to navigate in place |
| `CopyButton` | Copies a value. Icon only by default; `label` adds a word. Turns into a check and announces "Copied" |
| `Id` | Any id, offset, hash, or address: monospace, cut in the middle (`head`, `tail`), the whole value in the tooltip and for screen readers, a copy button on hover and focus |

### Status and feedback

| Component | Use it for |
| --- | --- |
| `StatusBadge` | An observed status (PLAN.md section 7.3): shape, word, and meaning on hover. `detail` adds words such as "parked"; `activity` adds a second badge such as `restarting` |
| `RoleBadge` | A workflow role: a dot in its role color, its name, and the party that plays it in monospace |
| `ActivityBadge`, `StatusGlyph` | An activity on its own; the status shape on its own, inside your own layout |
| `Badge` | A small fact in a tone: a layout, a step class, "no auth". Give it a `glyph` when the tone carries meaning, or an `icon` when it names a kind, such as a topology update among transactions |
| `Statement` | What an action does, said before it runs: what it changes, what it leaves alone, what comes next. A quiet well with an info mark above the button that runs it, in a form, a dialog, or a card; `title` for a short heading, a list for several lines. What the action interrupts or loses goes in a warn or danger `Callout` |
| `Callout` | A state that needs attention, in a tone, with a title, a body, and `actions`. Its icon follows the tone; `glyph` or `icon` override it. `role="alert"` only for something that just went wrong |
| `ToastProvider`, `useToast` | What just happened: plan made, approved, failed, copied. Danger toasts stay until dismissed |
| `Meter` | A reading against a limit, such as memory; `projected` is drawn striped. Turns amber above 85% |
| `Skeleton`, `Spinner` | Loading. Skeletons in the shape of what loads; the region says so with `aria-busy` or a status message. A spinner only inside a button or a small inline status |
| `Tooltip` | A longer description of a control, on hover and focus. Never the only place something important is said |

### Forms

`TextField`, `TextareaField`, `SelectField`, `CheckboxField`, `SwitchField`, `RadioGroup`, and `SegmentedControl` are native controls, restyled. Every one has a `label` above (or beside, for checkboxes and switches), an optional `hint`, and an `error` that sets `aria-invalid` and is read through `aria-describedby`. `mono` sets ids and JSON in the monospace face. `SelectField` also takes groups, `{ group, options }`, drawn as native option groups: use them when a long list splits naturally, such as a validator's packages with the Daml system packages last. `FieldRow` puts fields side by side, wrapping when narrow, and keeps any other child, such as a button, level with their controls whatever hints or errors they show; give a field a `className` to fix its width. `FileDrop` is a native file input stretched over a calm drop target, for a file to upload: the input keeps its keyboard and screen reader behavior, and a dropped file lands in it as if picked. Use a switch for a setting that takes effect at once, a checkbox for a choice that is submitted, a radio group for one of a few options with hints, and a segmented control for two to four short, view-like choices.

### Overlays

`Dialog` for a short task that needs focus: a title, a `description`, a body, and a `footer` with cancel at the left of the primary action. `ConfirmDialog` before anything disruptive or destructive: it lists `consequences` (what is interrupted, what is lost) in the tone of the action, and its confirm button is `warn` or `danger`.

### Pictures

`PlanView` draws a plan: each step on a rail with its number or state mark, its class, what it interrupts or loses, and why it failed. `foldDone` folds each run of done steps into one line ("6 steps done") that opens in place; use it for a plan that runs or ran, so the running, waiting, failed, and uncertain steps, and what the waiting ones interrupt or lose, stay in view. `NetworkView` draws the network: light nodes with a ring in the status tone, the status shape at the bottom right, the name and status words underneath, on a faint dot grid. Pending nodes and links are dashed in the accent; departed nodes are faded with a dotted ring; unknown is a dashed ring. It pans and zooms inside its frame: the wheel or a pinch zooms at the pointer, a drag pans (and never selects), `+`, `-`, the arrows, and `0` work while it or a node has focus, and **Zoom in**, **Zoom out**, and **Fit the network** sit at its bottom right. It fits the whole network until someone moves the view; the view math is in `view-box.ts`, and `use-viewport.tsx` is the hook both pictures share.

`WorkflowBoard` draws a workflow from left to right on the same dot grid, and moves the same way. A step is a card: a bar in the color of the role that acts, a create (`plus`) or exercise (`bolt`) mark on the role's soft fill, the title, the action in monospace, and under a rule the role and its party at the left and the counts at the right (`filter` for its conditions, `workflow` for its legs, `contract-in` for what comes in disclosed, `eye` for who is expected to see it). An outcome is a pill: the ok tone with `check-circle` for success, the neutral tone with `flag` otherwise. A start mark leads in. Ways out of the main path, such as a release, are dashed; a loop back is dotted and runs underneath. A run lays its state over the board as a pill on each step's top edge (done in the ok tone, waiting in the busy tone with a dashed frame, unknown dashed), fades the steps it has not reached, turns its path green, and puts a danger pill on the top left of a step where it differs from the spec. A done step keeps its frame, so the role's color stays the only color on the card. `WorkflowMatrix` says who sees what, beside it: rows of `RoleBadge`, a column per step or sub-action, a filled dot where a role acts, a ring where it sees, a dash where it does not, and a legend under it.

### Icons

`Icon` draws one of the kit's line icons (`ICON_NAMES`): navigation (`network`, `plug`, `apps`, `deploy`, `ledger`, `topology`, `permissions`, `kit`, and `book` for the guide), theme (`sun`, `moon`, `monitor`), actions (`copy`, `check`, `plus`, `minus`, `fit`, `x`, `refresh`, `search`, `more`, `filter`, `play`, `pause`, `trash`, `menu`, `terminal`, `key`, `external`, `transfer`, chevrons), and feedback (`alert`, `info`, `check-circle`, `x-circle`, `offline`), and workflows (`workflow`, `bolt` for a choice, `flag` for an ending, `eye` for who sees, `contract-in` for a disclosed contract, `clock` for waiting). 16px in buttons and lists, 14px in small controls, 20px in empty states. An icon is decoration unless you give it a `label`. A new icon is drawn by hand on the 16px grid with a 1.5 stroke and added to `src/icons.ts`; never copied from an icon set.

## Page structure

A screen is, top to bottom:

1. **`PageHeader`**: the title (one or two words, the nav label), one line on what the screen is for, facts in `meta` (`KeyValue layout="inline"` works well), the primary action and at most two others at the right, and `Tabs` if the screen has views.
2. **Callouts that apply to the whole page**, right under the header: the last known state after a failed refresh, a restart in progress, a spec that is ahead of the network.
3. **Content in cards**, on a grid with `--st-space-4` (16px) gaps. The common layout is a main column and a 360 to 420px side column for the selected item, its plan, or a form. Below 1100px it becomes one column.

Inside a card: a table fills a `flush` card; details use `KeyValue`; a small heading inside a card is 13px semibold (`--st-text-sm`), not another card. Actions that belong to a card go in its header (`actions`) or its `footer`.

Loading: the page's shape in skeletons, or a `Table` with `loading`. Empty: `EmptyState` with the one action that fills it. Failed: `Callout tone="unknown"` with what failed and "Try again"; if older data exists, show it with a warning callout that says from when.

## Showing status, unknown, and what an action costs

- **Status never by color alone.** Use `StatusBadge` (shape, word, tooltip) or `Badge` with a `glyph`. In your own layout, put the word next to the color.
- **Unknown is not absent.** A reader that fails reports unknown. Show `StatusBadge status="unknown"`, `Badge tone="unknown" glyph="question"`, or `Callout tone="unknown"`. Never draw an empty table, a zero, or "none" for something you could not read. `toObservedStatus` turns anything unrecognized into `unknown`.
- **Busy keeps the status.** While a unit restarts, show its status with `activity="restarting"` next to it, not instead of it.
- **Say the cost first.** A disruptive action uses a `warn` button and a `ConfirmDialog` or a `PlanView` that says what it interrupts and for how long. A destructive action uses a `danger` button and says what is lost, read from the node where it can be. Safe actions run without asking.

## Checklist for restyling a feature screen

Work in your feature's `web/` folder only. Keep every behavior, route, and accessible name; change how it looks.

1. Replace the hand-made `<div className={styles.head}><h1>…</h1>…</div>` with `PageHeader`. Move the screen's description into `description`, facts into `meta`, buttons into `actions`, and the views into `tabs`.
2. Replace hand-made tab links (`.tabs`, `.tab`, `InPageLink`) with `Tabs`, passing `href` and calling `ctx.navigate` from `onSelect`. Delete the tab CSS.
3. Use `Card` for new sections; switch `Panel` to `Card` as you touch it. Add a `description` where a card's purpose is not obvious. Put close buttons in `actions` as `IconButton icon="x"`.
4. Replace `<dl className={styles.facts…}>` with `KeyValue` (`columns` in a detail card, `inline` for facts under a title).
5. Replace ids, party ids, offsets, hashes, and addresses in monospace spans with `Id`, and local copy buttons with `CopyButton`. Remove clipboard code from the feature.
6. Mark number columns `numeric: true`. Give long tables `maxHeight`. Show `loading` rows instead of a "Loading…" paragraph, and an `EmptyState` in `empty`.
7. Replace "Loading…" paragraphs with skeletons or `Spinner` with a label, and native `<progress>` with `Meter`.
8. Use icons where they help scanning: `icon` on primary and refresh buttons, `IconButton` for close and more. Do not add icons to every button.
9. Check every failed read shows unknown, every status has a shape and a word, and every disruptive or destructive action says what it interrupts or loses before it runs.
10. Delete CSS the kit now covers. What is left uses tokens only: no hex colors, no pixel font sizes, no `font-weight: 700` or `650` (use 600), no uppercase labels.
11. Look at the screen in light and dark, at about 1440px, 1200px, 800px, and 375px wide, with keyboard focus: nothing clipped, nothing crowded, focus always visible, tables scrolling inside their cards, and no sideways scroll of the page.
12. Run `npm run check`.

### Notes per feature

- **network**: the header facts (`name`, `instance`, `spec revision`, `applied`, `observed`) become `PageHeader meta` with `KeyValue inline`, and "Add validators" its primary action. `common.tsx` has its own `CopyButton` and `CloseButton`, and `UnitPanel` a `CopyValue`: use the kit's `CopyButton`, `IconButton`, and `Id`. `.facts2` becomes `KeyValue`. The host chips above the picture can be `StatusBadge` with a mono name. `PlanPanel` uses a native `<progress>`: use `Meter`. The legend can stay, with icon-sized line samples.
- **deploy**: tabs to `Tabs`; `.facts` in `DarsTab` and `SubmitTab` to `KeyValue`; the native textareas in `common.tsx` and `GeneratedForm.tsx` to `TextareaField mono`; the DAR file input keeps the native control, which the theme styles.
- **ledger**: the unit bar (`UnitBar`) is a row of buttons, each with its collector's badge; keep the buttons, draw them like secondary buttons, and mark the selected one with `--st-color-accent-soft` and `--st-color-accent-text`, as the sidebar does; update ids and offsets to `Id`; `parts.tsx` `.facts` to `KeyValue`; the `Pending` "Loading …" helper to skeletons or `Table loading`.
- **topology**: `InPageLink` tabs to `Tabs`; the description under the title to `PageHeader description`; the vetting matrix is already a kit `Table`, so give it `maxHeight` for a sticky header; `.facts` in `PartiesView` and `TimelineView` to `KeyValue`; the 650 weights in `Topology.module.css` to 600.
- **permissions**: tabs to `Tabs`; the `×` remove button in `UsersTab` to `IconButton icon="x"` with a label that names the right; the "Read again" button to `Button icon="refresh"`.
