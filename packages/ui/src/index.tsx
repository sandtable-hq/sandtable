// @canton-workbench/ui: in-house components on native elements, CSS modules, and SVG.
// Import the theme once at the app root: import "@canton-workbench/ui/theme.css".

export { Badge, GlyphPaths, StatusBadge, StatusGlyph } from "./Badge.tsx";
export type { BadgeProps, StatusBadgeProps, StatusGlyphProps } from "./Badge.tsx";
export { Button } from "./Button.tsx";
export type { ButtonProps, ButtonVariant } from "./Button.tsx";
export { ConfirmDialog, Dialog } from "./Dialog.tsx";
export type { ConfirmDialogProps, DialogProps } from "./Dialog.tsx";
export { CheckboxField, SegmentedControl, SelectField, TextField } from "./Field.tsx";
export type { CheckboxFieldProps, SegmentedControlProps, SelectFieldProps, SelectOption, TextFieldProps } from "./Field.tsx";
export { NetworkView } from "./NetworkView.tsx";
export type { NetworkEdgeState, NetworkViewEdge, NetworkViewNode, NetworkViewProps } from "./NetworkView.tsx";
export { Callout, Panel, VisuallyHidden } from "./Panel.tsx";
export type { CalloutProps, PanelProps } from "./Panel.tsx";
export { PlanView } from "./PlanView.tsx";
export type { PlanViewProps, PlanViewStep } from "./PlanView.tsx";
export { Table } from "./Table.tsx";
export type { Column, TableProps } from "./Table.tsx";
export { ToastProvider, useToast } from "./Toast.tsx";
export type { Toaster, ToastInput, ToastTone } from "./Toast.tsx";

export { cx } from "./cx.ts";
export { initials, layoutNetwork, ringCapacity, trimSegment } from "./network-layout.ts";
export type { LayoutNode, NetworkLayout, NodeKind, PlacedNode, Point } from "./network-layout.ts";
export {
  consequences,
  countByClass,
  describeMemory,
  describeRestart,
  formatApproxSeconds,
  formatMiB,
  joinNames,
  memoryShare,
  needsApproval,
  PLAN_STEP_STATES,
  presentClass,
  presentStepState,
  STEP_CLASSES,
  summarizeSteps,
  worstClass,
} from "./plan.ts";
export type { ClassifiedStep, ClassPresentation, MemoryEstimate, PlanStepState, SharedRestart, StepClass } from "./plan.ts";
export { glyphParts, isObservedStatus, OBSERVED_STATUSES, presentStatus, toObservedStatus } from "./status.ts";
export type { GlyphPart, GlyphShape, ObservedStatus, StatusPresentation, Tone } from "./status.ts";
