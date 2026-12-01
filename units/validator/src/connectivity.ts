// Taking a validator offline and bringing it back online (PLAN.md section 6.7): its participant is
// disconnected from its synchronizers through the Admin API, or connected to them again. Its hosts
// keep running and nothing restarts, so these steps are safe. Each one probes, acts, and probes:
// the probe lists the participant's synchronizers and whether each is connected, so a step whose
// effect is already there is skipped, and the offline step also serves to disconnect the participant
// again after its hosts restarted, which connects it by itself.
//
// Whether the validator app connects a disconnected participant again by itself is open (PLAN.md
// section 6.7, spike E13). If it does so at once, the offline step fails and says so.

import type { ConnectivityDirection, NodeAccess, ParticipantAdminApi, StepContext, StepDef, SynchronizerConnection } from "@sandtable/model";

// What taking a validator offline interrupts. Said on its step, before it runs.
export function offlineInterrupts(id: string): string {
  return `${id} stops seeing and confirming transactions, and its apps get errors, until it is brought online. Nothing is lost: its processes keep running, and nothing restarts`;
}

// The participant's Admin API. A daemon without Admin API access cannot take a validator offline.
export function participantAdmin(nodes: NodeAccess, id: string): ParticipantAdminApi {
  if (nodes.admin === undefined)
    throw new Error(`Sandtable has no Admin API access to ${id}'s participant, so its synchronizer connections cannot be read or changed`);
  return nodes.admin(id).participant;
}

export function connectedOnes(connections: readonly SynchronizerConnection[]): SynchronizerConnection[] {
  return connections.filter((connection) => connection.connected);
}

// Registrations the participant can connect to and is not connected to. Only an active one can
// connect (model admin.ts).
export function disconnectedOnes(connections: readonly SynchronizerConnection[]): SynchronizerConnection[] {
  return connections.filter((connection) => connection.status === "active" && !connection.connected);
}

function aliases(connections: readonly SynchronizerConnection[]): string {
  return connections.map((connection) => connection.alias).join(", ");
}

function stopIfAborted(ctx: StepContext): void {
  if (ctx.signal.aborted) throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new Error("cancelled");
}

// Offline: disconnects the participant from every synchronizer it is connected to. Done when it is
// connected to none. A list that cannot be read is unknown, never done.
export function disconnectStep(id: string): StepDef {
  return {
    id: `${id}:disconnect`,
    class: "safe",
    title: `Disconnect ${id}'s participant from its synchronizers`,
    interrupts: offlineInterrupts(id),
    loses: null,
    deadlineMs: 120_000,
    async probe(ctx) {
      try {
        return connectedOnes(await participantAdmin(ctx.nodes, id).synchronizers()).length === 0 ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const participant = participantAdmin(ctx.nodes, id);
      const connected = connectedOnes(await participant.synchronizers());
      for (const connection of connected) {
        stopIfAborted(ctx);
        await participant.disconnect(connection.alias);
        ctx.log(`disconnected ${id}'s participant from ${connection.alias}`);
      }
      // Read again at once: something that connects it again right away is named here, rather than
      // by the engine's probe that follows.
      const again = connectedOnes(await participant.synchronizers());
      if (again.length > 0) {
        throw new Error(
          `${id}'s participant is connected to ${aliases(again)} again right after it was disconnected. Something connects it again, ` +
            `perhaps its validator app (PLAN.md section 6.7, spike E13), so it does not stay offline`,
        );
      }
    },
  };
}

// Online: connects the participant to every active synchronizer it is registered with and not
// connected to. Done when there is none.
export function reconnectStep(id: string): StepDef {
  return {
    id: `${id}:reconnect`,
    class: "safe",
    title: `Connect ${id}'s participant to its synchronizers again`,
    interrupts: null,
    loses: null,
    deadlineMs: 300_000,
    async probe(ctx) {
      try {
        return disconnectedOnes(await participantAdmin(ctx.nodes, id).synchronizers()).length === 0 ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const participant = participantAdmin(ctx.nodes, id);
      const unanswered: string[] = [];
      for (const connection of disconnectedOnes(await participant.synchronizers())) {
        stopIfAborted(ctx);
        if (await participant.reconnect(connection.alias)) ctx.log(`connected ${id}'s participant to ${connection.alias} again`);
        else unanswered.push(connection.alias);
      }
      if (unanswered.length > 0) {
        throw new Error(
          `${unanswered.join(", ")} did not answer, so ${id} is still disconnected from ${unanswered.length === 1 ? "it" : "them"}. Bring it online again once the synchronizer runs`,
        );
      }
    },
  };
}

export function connectivitySteps(direction: ConnectivityDirection, id: string): StepDef[] {
  return direction === "offline" ? [disconnectStep(id)] : [reconnectStep(id)];
}
