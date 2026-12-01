// A runtime driver bound to one step: every call carries the step's cancel signal and at most the
// time the step has left, so a cancel or a passed deadline reaches the Docker commands the step
// runs (model runtime.ts CallOptions). A call that names a shorter timeout keeps it.

import type { CallOptions, RuntimeDriver } from "@sandtable/model";

export function boundDriver(driver: RuntimeDriver, signal: AbortSignal, deadlineAt: number): RuntimeDriver {
  const call = (options?: CallOptions): CallOptions => {
    const remaining = Math.max(1, deadlineAt - Date.now());
    return {
      signal: options?.signal === undefined ? signal : AbortSignal.any([signal, options.signal]),
      timeoutMs: Math.min(options?.timeoutMs ?? remaining, remaining),
    };
  };
  return {
    preflight: (input, options) => driver.preflight(input, call(options)),
    mergedConfig: (project, options) => driver.mergedConfig(project, call(options)),
    up: (project, options) => driver.up(project, { ...options, ...call(options) }),
    stop: (project, options) => driver.stop(project, call(options)),
    down: (project, options) => driver.down(project, { ...options, ...call(options) }),
    snapshot: (project, options) => driver.snapshot(project, call(options)),
    stats: (project, options) => driver.stats(project, call(options)),
    exec: (container, argv, options) => driver.exec(container, argv, call(options)),
    logs: (container, options) => driver.logs(container, { ...options, ...call(options) }),
    imageDigests: (images, options) => driver.imageDigests(images, call(options)),
    listProjects: (prefix, options) => driver.listProjects(prefix, call(options)),
    ...(driver.freeDiskMiB === undefined
      ? {}
      : { freeDiskMiB: (image: string, options?: CallOptions) => driver.freeDiskMiB?.(image, call(options)) ?? Promise.resolve(null) }),
  };
}

// How long a read for status may take: status is asked for often and must not hang.
export const STATUS_CALL: CallOptions = { timeoutMs: 10_000 };
