# @sandtable/store

Reads and writes the files Sandtable keeps (PLAN.md section 7.1). Node built-ins and the model's schemas only. Workstream D.

| File | Where | Written how |
| --- | --- | --- |
| Spec | `sandtable.json` | `readSpec` parses with the model's `parseSpec` and keeps every problem with its path. `writeSpec` writes the JSON as given, so defaults the developer left out stay out |
| Lock | `sandtable.lock.json` | `lockFile(path)`, validated with `LockSchema` |
| State | `.sandtable/<network>/state.json` | `StateFile`, validated with `NetworkStateSchema`, owner-only |
| Journal | `.sandtable/<network>/journal.jsonl` | `JournalWriter` appends one entry per line and flushes each to disk before `append` resolves |
| Plans | `.sandtable/<network>/plans.json` | Path only. `packages/services` owns the format |
| Guard | `.sandtable/<network>/daemon.lock` | `acquireGuard`: one daemon per network directory |
| Daemon file | `.sandtable/<network>/daemon.json` | `writeDaemonInfo`: the daemon's port and session token for the CLI, owner-only |
| Env file | `.sandtable/<network>/env.json` | Path only. `packages/services` writes the connection contract there with `writeFileAtomic`, owner-only, because it holds admin tokens |

## Guarantees

- **Atomic replacement.** Every document is written to a temporary file in the same directory, flushed, renamed over the target, and the directory is flushed. A crash leaves the old content or the new, never a mix.
- **Owner-only.** State, the journal, the guard, the daemon file, and the env file are mode 0600 in a 0700 directory, because they hold onboarding secrets and the session token. The spec and the lock are 0644: they are committed.
- **Broken is not missing.** A file that does not exist reads as `null`. A file that exists but does not match its schema throws `InvalidFileError` with each problem's path. Nothing treats one as the other.
- **Torn journal lines.** A crash in the middle of an append can leave an incomplete last line. `readJournal` skips it and reports `tornTail`. `JournalWriter.open` cuts it off, or adds the missing newline when the last entry is complete, so the next entry starts on its own line. A broken line in the middle is reported in `problems` and skipped.
- **Validated writes.** Writing a state, lock, or journal entry the schema rejects throws. Such a value is a bug in the caller and is never persisted.

## The guard

`acquireGuard` creates `daemon.lock` exclusively and writes the process id, start time, and host name into it. If the file exists and its process still runs on this host, it throws `GuardHeldError` naming the holder. A guard whose process is gone, or a file that was never finished, is stale: it is removed and taken. A guard written on another host is always respected. `release` removes the guard only if it is still the one this process wrote.

Liveness is checked by process id only. A process id reused by an unrelated process after a crash keeps the guard held until that process ends; the start time in the file is there for a person to judge.
