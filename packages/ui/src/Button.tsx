import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import { isIconName, type IconName } from "./icons.ts";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "warn" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * `primary` for the one main action of a page or dialog, `secondary` for the rest, `ghost` for
   * quiet actions in toolbars and headers, `warn` for a disruptive action, `danger` for a destructive one.
   */
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  /** Shows a spinner and blocks clicks while an action runs. */
  busy?: boolean | undefined;
  /** An icon before the label: a kit icon name, or any node. */
  icon?: IconName | ReactNode;
  /** An icon after the label, such as a chevron or an external-link mark. */
  iconEnd?: IconName | ReactNode;
  ref?: Ref<HTMLButtonElement> | undefined;
}

function renderIcon(icon: IconName | ReactNode, size: ButtonSize): ReactNode {
  if (isIconName(icon)) return <Icon name={icon} size={size === "sm" ? 14 : 16} />;
  return icon;
}

/** A native button. Use `warn` for a disruptive action and `danger` for a destructive one. */
export function Button({
  variant = "secondary",
  size = "md",
  busy = false,
  icon,
  iconEnd,
  className,
  children,
  disabled,
  type = "button",
  ref,
  ...rest
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(styles.button, styles[variant], styles[size], className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner size={size === "sm" ? 12 : 14} /> : icon ? renderIcon(icon, size) : null}
      {children}
      {iconEnd ? renderIcon(iconEnd, size) : null}
    </button>
  );
}

export interface ButtonLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  icon?: IconName | ReactNode;
  iconEnd?: IconName | ReactNode;
  /** Called instead of following the link on a plain click, to navigate inside the app. A click with a modifier key, or a middle click, still opens the link as the browser does. */
  onNavigate?: ((href: string) => void) | undefined;
  ref?: Ref<HTMLAnchorElement> | undefined;
}

function plainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * A real link drawn as a button, for an action that goes to another view: it opens in a new tab
 * like any link. Usually `ghost` and `sm`, beside the buttons of a row or a card.
 */
export function ButtonLink({ href, variant = "ghost", size = "md", icon, iconEnd, onNavigate, onClick, className, children, ref, ...rest }: ButtonLinkProps) {
  return (
    <a
      ref={ref}
      href={href}
      className={cx(styles.button, styles[variant], styles[size], className)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || onNavigate === undefined || !plainClick(event)) return;
        event.preventDefault();
        onNavigate(href);
      }}
      {...rest}
    >
      {icon ? renderIcon(icon, size) : null}
      {children}
      {iconEnd ? renderIcon(iconEnd, size) : null}
    </a>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  /** What the button does. Becomes its accessible name and its tooltip. */
  label: string;
  variant?: "ghost" | "secondary" | "primary" | undefined;
  /** `xs` is a round 18px button that sits inside a chip or a badge and takes its color. */
  size?: ButtonSize | "xs" | undefined;
  busy?: boolean | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}

/** A square button with only an icon. Its label is the accessible name and the tooltip. */
export function IconButton({
  icon,
  label,
  variant = "ghost",
  size = "md",
  busy = false,
  className,
  disabled,
  type = "button",
  title,
  ref,
  ...rest
}: IconButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(styles.button, styles.iconOnly, styles[variant], styles[size], className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      aria-label={label}
      title={title ?? label}
      {...rest}
    >
      {busy ? <Spinner size={size === "sm" || size === "xs" ? 12 : 14} /> : <Icon name={icon} size={size === "xs" ? 12 : size === "sm" ? 14 : 16} />}
    </button>
  );
}

export interface SpinnerProps {
  size?: number | undefined;
  /** Names what is loading. Without it the spinner is decoration and hidden. */
  label?: string | undefined;
  className?: string | undefined;
}

/** A small spinning ring in the current color. */
export function Spinner({ size = 14, label, className }: SpinnerProps) {
  return (
    <span
      className={cx(styles.spinner, className)}
      style={{ width: size, height: size }}
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
