import { Callout } from "@canton-workbench/ui";

/** Shown when the page was opened without a session token. */
export function NoToken() {
  return (
    <main style={{ maxWidth: 640, margin: "64px auto", padding: "0 16px" }}>
      <h1>Canton Workbench</h1>
      <Callout tone="warn" title="This page has no session token">
        <p>
          Open the address the workbench daemon printed when it started. It ends in <code>#token=…</code>. The token stays in this tab only, and is never sent
          in a query string.
        </p>
      </Callout>
    </main>
  );
}
