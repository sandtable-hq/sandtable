// @sandtable/ui: in-house components on native elements, CSS modules, and SVG.
// Import the theme once at the app root: import "@sandtable/ui/theme.css".
// DESIGN.md says which component to use when.
//
// The kit presents the model's vocabularies (statuses, activities, step classes, step states). It
// does not re-export them: import those from @sandtable/model.

export { ActivityBadge, Badge, GlyphPaths, StatusBadge, StatusGlyph } from "./Badge.tsx";
export type { ActivityBadgeProps, BadgeProps, StatusBadgeProps, StatusGlyphProps } from "./Badge.tsx";
export { Button, ButtonLink, IconButton, Spinner } from "./Button.tsx";
export type { ButtonLinkProps, ButtonProps, ButtonSize, ButtonVariant, IconButtonProps, SpinnerProps } from "./Button.tsx";
export { Callout } from "./Callout.tsx";
export type { CalloutProps } from "./Callout.tsx";
export { Card, Panel } from "./Card.tsx";
export type { CardProps, PanelProps } from "./Card.tsx";
export { CopyButton, Id } from "./Copy.tsx";
export type { CopyButtonProps, IdProps } from "./Copy.tsx";
export { ConfirmDialog, Dialog } from "./Dialog.tsx";
export type { ConfirmDialogProps, DialogProps } from "./Dialog.tsx";
export { EmptyState } from "./EmptyState.tsx";
export type { EmptyStateProps } from "./EmptyState.tsx";
export { FileDrop } from "./FileDrop.tsx";
export type { FileDropProps } from "./FileDrop.tsx";
export { CheckboxField, FieldRow, RadioGroup, SegmentedControl, SelectField, SwitchField, TextareaField, TextField } from "./Field.tsx";
export type {
  CheckboxFieldProps,
  FieldRowProps,
  RadioGroupProps,
  RadioOption,
  SegmentedControlProps,
  SegmentedOption,
  SelectFieldProps,
  SelectOption,
  SelectOptionGroup,
  SwitchFieldProps,
  TextareaFieldProps,
  TextFieldProps,
} from "./Field.tsx";
export { Icon } from "./Icon.tsx";
export type { IconProps } from "./Icon.tsx";
export { KeyValue } from "./KeyValue.tsx";
export { Markdown, MARKDOWN_PARTS } from "./Markdown.tsx";
export type { MarkdownHeading, MarkdownLink, MarkdownPart, MarkdownProps } from "./Markdown.tsx";
export type { KeyValueItem, KeyValueProps } from "./KeyValue.tsx";
export { Meter } from "./Meter.tsx";
export type { MeterProps } from "./Meter.tsx";
export { NetworkView } from "./NetworkView.tsx";
export type { NetworkEdgeState, NetworkViewEdge, NetworkViewGroup, NetworkViewNode, NetworkViewProps } from "./NetworkView.tsx";
export { PageHeader } from "./PageHeader.tsx";
export type { PageHeaderProps } from "./PageHeader.tsx";
export { PlanView } from "./PlanView.tsx";
export type { PlanViewProps, PlanViewStep } from "./PlanView.tsx";
export { Skeleton } from "./Skeleton.tsx";
export { Statement } from "./Statement.tsx";
export type { StatementProps } from "./Statement.tsx";
export type { SkeletonProps } from "./Skeleton.tsx";
export { Table } from "./Table.tsx";
export type { Column, TableProps } from "./Table.tsx";
export { Tabs } from "./Tabs.tsx";
export type { TabItem, TabsProps } from "./Tabs.tsx";
export { ToastProvider, useOptionalToast, useToast } from "./Toast.tsx";
export type { Toaster, ToastInput, ToastTone } from "./Toast.tsx";
export { RoleBadge } from "./RoleBadge.tsx";
export type { RoleBadgeProps } from "./RoleBadge.tsx";
export { Tooltip } from "./Tooltip.tsx";
export type { TooltipProps } from "./Tooltip.tsx";
export { VisuallyHidden } from "./VisuallyHidden.tsx";
export { WorkflowBoard } from "./WorkflowBoard.tsx";
export type {
  WorkflowBoardLeg,
  WorkflowBoardLink,
  WorkflowBoardProps,
  WorkflowBoardRole,
  WorkflowBoardStep,
  WorkflowStepKind,
  WorkflowStepState,
} from "./WorkflowBoard.tsx";
export { WorkflowMatrix } from "./WorkflowMatrix.tsx";
export type { WorkflowCell, WorkflowMatrixColumn, WorkflowMatrixProps, WorkflowMatrixRole } from "./WorkflowMatrix.tsx";

export { cx } from "./cx.ts";
export { truncateMiddle } from "./format.ts";
export { ICON_NAMES, iconParts, isIconName } from "./icons.ts";
export type { IconName, IconPart } from "./icons.ts";
export { layoutFlow } from "./flow-layout.ts";
export type { FlowArrow, FlowEdge, FlowLayout, FlowLayoutOptions, FlowLinkInput, FlowNodeInput, PlacedFlowNode } from "./flow-layout.ts";
export { ROLE_COLORS, roleSlots, roleStyle } from "./roles.ts";
export type { RoleSlot } from "./roles.ts";
export { describeHostMemory, describeMemoryUse, formatMiB, HIGH_MEMORY_SHARE, shareOf } from "./memory.ts";
export { initials, layoutNetwork, ringCapacity, trimSegment } from "./network-layout.ts";
export type { LayoutNode, NetworkLayout, NodeKind, PlacedNode, Point } from "./network-layout.ts";
export {
  consequences,
  countByClass,
  describeDoneRun,
  describeMemory,
  describeRestart,
  foldDoneSteps,
  formatApproxSeconds,
  joinNames,
  memoryShare,
  needsApproval,
  presentClass,
  presentStepState,
  summarizeSteps,
  worstClass,
} from "./plan.ts";
export type { ClassifiedStep, ClassPresentation, NumberedStep, PlanRow, SharedRestart } from "./plan.ts";
export { glyphParts, isObservedStatus, isUnitActivity, presentActivity, presentStatus, toObservedStatus } from "./status.ts";
export type { ActivityPresentation, GlyphPart, GlyphShape, StatusPresentation, Tone } from "./status.ts";
