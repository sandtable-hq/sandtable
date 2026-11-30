// HTTP probes against nodes. A probe that cannot reach its target reports that,
// it never reports "absent".

export interface HttpProbe {
  url: string;
  status: number | "unreachable";
  body: string;
}

export async function http(url: string, init: RequestInit = {}, timeoutMs = 5000, maxBody = 1_000_000): Promise<HttpProbe> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    return { url, status: response.status, body: (await response.text()).slice(0, maxBody) };
  } catch (error) {
    return { url, status: "unreachable", body: error instanceof Error ? error.message : String(error) };
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Polls until `check` returns a value, or fails after `timeoutMs`. Returns the value and the seconds waited.
export async function waitFor<T>(
  label: string,
  check: () => Promise<T | undefined>,
  timeoutMs: number,
  intervalMs = 5000,
): Promise<{ value: T; seconds: number }> {
  const started = Date.now();
  let lastLog = 0;
  for (;;) {
    const value = await check();
    const elapsed = Date.now() - started;
    if (value !== undefined) return { value, seconds: Math.round(elapsed / 1000) };
    if (elapsed > timeoutMs) throw new Error(`timed out after ${Math.round(elapsed / 1000)}s waiting for ${label}`);
    if (elapsed - lastLog >= 30000) {
      console.log(`  waiting for ${label}: ${Math.round(elapsed / 1000)}s`);
      lastLog = elapsed;
    }
    await sleep(intervalMs);
  }
}
