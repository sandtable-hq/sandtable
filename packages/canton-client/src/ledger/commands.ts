// Submitting commands. JSON Ledger API, CommandService.

import { NodeError, type LedgerCommand, type LedgerUpdate, type Submission } from "@sandtable/model";
import { object, parseBody } from "../wire.ts";
import { ledgerCall, type LedgerContext } from "./context.ts";
import { transactionFormat, transactionFrom } from "./update-codec.ts";
import { updateByOffset } from "./updates.ts";

export function commandToWire(command: LedgerCommand): Record<string, unknown> {
  if (command.kind === "create") return { CreateCommand: { templateId: command.templateId, createArguments: command.arguments } };
  return { ExerciseCommand: { templateId: command.templateId, contractId: command.contractId, choice: command.choice, choiceArgument: command.argument } };
}

// POST /v2/commands/submit-and-wait-for-transaction { commands: JsCommands, transactionFormat } -> { transaction }.
// The transaction comes back as the acting parties see it, in the ledger-effects shape.
//
// A command id used before within the deduplication period answers DUPLICATE_COMMAND, whose context
// may carry completion_offset (the command deduplication guide on docs.canton.network). The earlier
// transaction is then read at that offset and returned. Without that offset, or when the read fails,
// the answer is a NodeError "conflict" with code DUPLICATE_COMMAND. Every other refusal, including a
// contract that is not found, is "rejected" with its upstream code.
//
// Not verified on a live network: the DUPLICATE_COMMAND context and the recovery through it.
export async function submit(ctx: LedgerContext, submission: Submission): Promise<LedgerUpdate> {
  const commands: Record<string, unknown> = {
    commands: submission.commands.map(commandToWire),
    commandId: submission.commandId,
    actAs: submission.actAs,
    readAs: submission.readAs,
    userId: ctx.actor.userId,
  };
  if (submission.synchronizerId !== null) commands.synchronizerId = submission.synchronizerId;
  const viewers = { kind: "parties" as const, parties: submission.actAs };
  return ledgerCall(
    ctx,
    {
      method: "POST",
      path: "/v2/commands/submit-and-wait-for-transaction",
      body: { json: { commands, transactionFormat: transactionFormat(viewers) } },
      timeoutMs: ctx.longTimeoutMs,
    },
    {
      decode: (response) => transactionFrom(ctx.unit, object(object(parseBody(response), response.what).transaction, response.what), response.what),
      recover: async (failure) => {
        if (failure.code !== "DUPLICATE_COMMAND") return null;
        const offset = failure.context.completion_offset;
        if (offset === undefined || !/^\d+$/.test(offset)) return null;
        try {
          const earlier = await updateByOffset(ctx, Number(offset), viewers);
          return earlier ? { value: earlier } : null;
        } catch (error) {
          if (error instanceof NodeError) return null;
          throw error;
        }
      },
      reason: (failure, reason) => {
        if (reason === "not-found") return "rejected";
        if (reason === "protocol" && failure.status >= 400 && failure.status < 500) return "rejected";
        return reason;
      },
    },
  );
}
