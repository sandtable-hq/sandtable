// Ctrl-C (SIGINT) or SIGTERM, as one promise that `open` waits on. Its handlers are added on the first
// call, once, and the same promise is returned after.
//
// It lives in its own module so that it is ready before main.ts awaits the command: a `let` or
// `const` that main.ts declared below its top-level `await runCli(...)` would not be initialized yet
// while the command runs, and reading it throws "Cannot access ... before initialization".

export interface SignalSource {
  once(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

export function interruptWaiter(source: SignalSource = process): () => Promise<void> {
  let interrupted: Promise<void> | null = null;
  return () => {
    interrupted ??= new Promise<void>((resolve) => {
      for (const signal of ["SIGINT", "SIGTERM"] as const) source.once(signal, () => resolve());
    });
    return interrupted;
  };
}
