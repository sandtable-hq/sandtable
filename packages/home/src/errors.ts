// What the home's functions throw when they cannot do what was asked, with a message to show the
// person as it is.

export class HomeError extends Error {
  // usage: the source or a flag was given wrongly. failed: everything else.
  readonly kind: "usage" | "failed";
  constructor(message: string, kind: "usage" | "failed" = "failed") {
    super(message);
    this.name = "HomeError";
    this.kind = kind;
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
