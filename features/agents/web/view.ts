// What the agents screen says, kept apart from React so it is tested without a browser.

import type { AgentAccess } from "@sandtable/model";
import { AGENT_NAME } from "../shared/types.ts";

export const ACCESS_TEXT: Readonly<Record<AgentAccess, { label: string; hint: string }>> = {
  read: {
    label: "Read",
    hint: "Read-only access to status, plans, logs, the ledger, topology, and permissions.",
  },
  operate: {
    label: "Read and operate",
    hint: "Also changes the network, deploys DARs, submits commands, and approves plans. Before it approves a step, it is told what the step interrupts or loses and asked to check with you.",
  },
};

// A problem with the name the person typed, or null.
export function nameProblem(name: string, taken: readonly string[]): string | null {
  if (name === "") return "Give the agent a name.";
  if (!AGENT_NAME.test(name)) return "Lowercase letters, digits, and hyphens, starting with a letter, at most 40 characters.";
  if (taken.includes(name)) return `${name} is connected already. Revoke it first to give it a new token.`;
  return null;
}

// "just now", "5 minutes ago", "3 hours ago", "2 days ago".
export function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

// What revoking takes away, said before it happens.
export function revokeConsequences(name: string): string[] {
  return [`${name} loses access at once, and its next call is refused.`, `Its MCP setup stops working until you connect it again, with a new token.`];
}
