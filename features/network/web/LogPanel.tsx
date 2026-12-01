// A unit's log lines, read from the shared processes it runs in (the core `unitLogs` route), as a
// tail that follows new lines while it is open.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UnitSnapshot, WebContext } from "@sandtable/model";
import { Button, Callout, Card, CopyButton, IconButton, SegmentedControl, Skeleton, TextField, VisuallyHidden } from "@sandtable/ui";
import { loadLogs, NETWORK_QUERY_KEYS } from "./api.ts";
import { clockTime, errorMessage } from "./common.tsx";
import { filterLines, FOLLOW_INTERVAL_MS, levelTone, logHosts, logText, logTime, MAX_TAIL_LINES, tailOf, type LevelFilter } from "./logs.ts";
import styles from "./NetworkScreen.module.css";

const SKELETON_WIDTHS = ["86%", "64%", "92%", "48%", "78%", "70%"];

export function LogPanel({ ctx, unit }: { ctx: WebContext; unit: UnitSnapshot }) {
  const logs = ctx.useQuery(NETWORK_QUERY_KEYS.logs(unit.id), (signal) => loadLogs(ctx.api, unit.id, signal));
  const [follow, setFollow] = useState(true);
  const [level, setLevel] = useState<LevelFilter>("all");
  const [filter, setFilter] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const { refetch } = logs;

  // There is no log stream in the control API, so following asks again while the tab is visible.
  useEffect(() => {
    if (!follow) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refetch();
    }, FOLLOW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [follow, refetch]);

  const tail = tailOf(logs.data ?? []);
  const shown = filterLines(tail, level, filter);

  useLayoutEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [follow, shown.length, logs.updatedAt]);

  const hosts = logHosts(tail);
  return (
    <Card
      title={`Logs of ${unit.id}`}
      flush
      actions={
        <>
          {shown.length > 0 ? <CopyButton text={logText(shown)} what={`${shown.length} log lines`} label="Copy lines" /> : null}
          <IconButton icon="refresh" size="sm" label="Read the logs again" onClick={refetch} busy={logs.fetching && !follow} />
          <Button size="sm" icon={follow ? "pause" : "play"} variant="secondary" onClick={() => setFollow(!follow)} aria-pressed={follow}>
            {follow ? "Pause" : "Follow"}
          </Button>
        </>
      }
      footer={
        <p className={styles.logStatus} role="status">
          {shown.length === tail.length ? `${tail.length} lines` : `${shown.length} of ${tail.length} lines`}
          {hosts.length > 0 ? ` from ${hosts.join(", ")}` : ""}, the newest {MAX_TAIL_LINES} at most.{" "}
          {logs.updatedAt !== null ? `Read at ${clockTime(logs.updatedAt)}. ` : ""}
          {follow ? `Following: reads again every ${FOLLOW_INTERVAL_MS / 1000} seconds.` : "Paused."}
          {logs.status === "error" && logs.data ? ` The last read failed, so these are the last lines known: ${errorMessage(logs.error)}` : ""}
          {tail.some((line) => line.unit === null) ? " Lines marked * come from the shared process and could not be tied to this unit." : ""}
        </p>
      }
    >
      <div className={styles.logToolbar}>
        <SegmentedControl<LevelFilter>
          label="Levels"
          value={level}
          options={[
            { value: "all", label: "All" },
            { value: "problems", label: "Warnings and errors" },
          ]}
          onChange={setLevel}
        />
        <TextField
          className={styles.logFilter}
          label="Filter"
          type="search"
          placeholder="Text or process"
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
          spellCheck={false}
        />
      </div>
      {logs.status === "error" && !logs.data ? (
        <div className={styles.logError}>
          <Callout tone="unknown" glyph="question" title="Logs unknown" role="status">
            {errorMessage(logs.error)}
          </Callout>
        </div>
      ) : (
        <div className={styles.logBox} ref={box} tabIndex={0} aria-label={`Log lines of ${unit.id}`}>
          {logs.data === undefined ? (
            <div className={styles.logLoading} aria-busy="true">
              <VisuallyHidden>Loading the log lines…</VisuallyHidden>
              {SKELETON_WIDTHS.map((width, index) => (
                <Skeleton key={index} width={width} />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <p className={styles.logEmpty}>{tail.length === 0 ? "No lines yet." : "No line matches the filter."}</p>
          ) : (
            <ol className={styles.logLines}>
              {shown.map((line, index) => {
                const tone = levelTone(line.level);
                return (
                  <li key={`${line.at}/${index}`} className={`${styles.logLine} ${tone === "neutral" ? "" : styles[tone]}`}>
                    <span className={styles.logTime} title={line.at}>
                      {logTime(line.at)}
                    </span>
                    <span className={styles.logHost} title={line.unit === null ? "Not attributed to one unit" : undefined}>
                      {line.host}
                      {line.unit === null ? "*" : ""}
                    </span>
                    <span className={`${styles.logLevel} ${tone === "neutral" ? "" : styles[tone]}`}>{line.level ?? ""}</span>
                    <span className={styles.logText}>{line.text}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </Card>
  );
}
