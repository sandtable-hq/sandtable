// What the shell shows in place of a screen: while it loads, when it fails, and for a path no
// module owns.

import type { ReactNode } from "react";
import { Button, Card, EmptyState, Skeleton, VisuallyHidden } from "@sandtable/ui";
import styles from "./ScreenStates.module.css";

/** The page's shape while a screen's code loads: a title, a line, and a card. */
export function ScreenLoading({ label }: { label: string }) {
  return (
    <div className={styles.loading} role="status" aria-busy="true">
      <VisuallyHidden>Loading {label}…</VisuallyHidden>
      <Skeleton width={180} height={26} />
      <Skeleton width="45%" />
      <div className={styles.loadingCard}>
        <Skeleton lines={4} />
      </div>
    </div>
  );
}

/** A screen that failed to load or render. Says what failed and offers to try again. */
export function ScreenError({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <div role="alert">
      <Card>
        <EmptyState
          icon="alert"
          title={title}
          description={<p className={styles.message}>{message}</p>}
          actions={
            <Button icon="refresh" onClick={onRetry}>
              Try again
            </Button>
          }
        />
      </Card>
    </div>
  );
}

/** A path no module owns. */
export function ScreenNotFound({ pathname, action }: { pathname: string; action: ReactNode }) {
  return (
    <Card>
      <EmptyState
        icon="search"
        title="Nothing here"
        description={
          <p>
            No screen owns <code>{pathname}</code>.
          </p>
        }
        actions={action}
      />
    </Card>
  );
}
