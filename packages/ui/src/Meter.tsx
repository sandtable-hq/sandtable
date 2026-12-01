import { cx } from "./cx.ts";
import { HIGH_MEMORY_SHARE, shareOf } from "./memory.ts";
import styles from "./Meter.module.css";

export interface MeterProps {
  /** Names the meter for assistive technology. */
  label: string;
  /** The current value, drawn solid. */
  value: number;
  max: number;
  /** A value a change would lead to, drawn lighter behind the current one. */
  projected?: number | null | undefined;
  /** The reading in words, such as "5.4 GiB of 7.7 GiB". */
  valueText: string;
  /** Share of `max` above which the meter turns to the warning tone. */
  high?: number | undefined;
  className?: string | undefined;
}

/** A horizontal bar for a reading against a limit, such as memory against what Docker has. */
export function Meter({ label, value, max, projected, valueText, high = HIGH_MEMORY_SHARE, className }: MeterProps) {
  const current = shareOf(value, max);
  const future = projected === null || projected === undefined ? null : shareOf(projected, max);
  const shown = future ?? current;
  return (
    <div
      className={cx(styles.meter, shown > high && styles.high, className)}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={projected ?? value}
      aria-valuetext={valueText}
    >
      {future !== null ? <div className={styles.projected} style={{ width: `${future * 100}%` }} /> : null}
      <div className={styles.value} style={{ width: `${current * 100}%` }} />
    </div>
  );
}
