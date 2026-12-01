import { cx } from "./cx.ts";
import { iconParts, type IconName } from "./icons.ts";
import styles from "./Icon.module.css";

export interface IconProps {
  name: IconName;
  /** Pixels. 16 in lists, buttons, and navigation; 14 inside small controls; 20 for empty states. */
  size?: number | undefined;
  /** Names the icon for assistive technology. Without it the icon is decoration and hidden. */
  label?: string | undefined;
  className?: string | undefined;
}

/** A line icon from the kit's set, in the current text color. */
export function Icon({ name, size = 16, label, className }: IconProps) {
  return (
    <svg
      className={cx(styles.icon, className)}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {iconParts(name).map((part, i) => (part.fill ? <path key={i} d={part.d} fill="currentColor" stroke="none" /> : <path key={i} d={part.d} />))}
    </svg>
  );
}
