import { cx } from "./cx.ts";
import { roleStyle, type RoleSlot } from "./roles.ts";
import styles from "./RoleBadge.module.css";

export interface RoleBadgeProps {
  /** The role's name, such as Buyer. */
  label: string;
  /** Its color, from `roleSlots`. Null draws it in the neutral tone. */
  slot: RoleSlot | null | undefined;
  /** The party that plays it, when known, such as the alias a run bound it to. */
  party?: string | null | undefined;
  className?: string | undefined;
}

/** A workflow role: a dot in the role's color, its name, and the party that plays it. */
export function RoleBadge({ label, slot, party, className }: RoleBadgeProps) {
  return (
    <span className={cx(styles.badge, className)} style={roleStyle(slot)}>
      <span className={styles.dot} aria-hidden="true" />
      <span className={styles.label}>{label}</span>
      {party ? <span className={styles.party}>{party}</span> : null}
    </span>
  );
}
