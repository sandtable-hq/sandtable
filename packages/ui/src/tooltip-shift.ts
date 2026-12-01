// How far to slide a tooltip sideways so it stays inside the window, with a margin. `box` is where
// the tooltip would be with no shift. Pure, so it is tested under Node.

export const TOOLTIP_MARGIN = 8;

export function tooltipShift(box: { left: number; right: number }, viewportWidth: number, margin = TOOLTIP_MARGIN): number {
  if (box.left < margin) return margin - box.left;
  if (box.right > viewportWidth - margin) return Math.max(margin - box.left, viewportWidth - margin - box.right);
  return 0;
}
