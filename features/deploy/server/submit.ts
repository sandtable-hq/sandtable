// Command submission (PLAN.md sections 7.5 and 14): one create or exercise command with JSON
// arguments, as an explicit user, through one validator, waiting for the transaction. The node's
// answer is the outcome, reported in the response rather than as an API error: a rejection is what
// the developer asked to see. A command id is kept per submission, so a submission whose outcome is
// uncertain can be sent again with the same id and the node answers with the earlier outcome.

import { NodeError, type LedgerCommand, type ServerContext, type Submission } from "@sandtable/model";
import { jsonObjectOf, listOf, templateIdProblem, type SubmitRequest } from "../shared/requests.ts";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import { SANDTABLE_USER, type SubmitResponse } from "../shared/types.ts";
import { requireValidator, type DeployDeps } from "./context.ts";
import { describeError, invalid } from "./errors.ts";
import { resolveParties } from "./parties.ts";

export function commandOf(body: SubmitRequest): LedgerCommand {
  const problem = templateIdProblem(body.templateId);
  if (problem !== null) throw invalid(problem);
  const args = jsonObjectOf(body.arguments);
  if (!args.ok) throw invalid(args.error);
  const templateId = body.templateId.trim();
  if (body.choice !== undefined && body.contractId !== undefined) {
    return { kind: "exercise", templateId, contractId: body.contractId.trim(), choice: body.choice.trim(), argument: args.value };
  }
  if (body.choice !== undefined || body.contractId !== undefined) throw invalid("to exercise a choice, give both choice and contractId");
  return { kind: "create", templateId, arguments: args.value };
}

export async function submit(body: SubmitRequest, ctx: ServerContext, deps: DeployDeps): Promise<SubmitResponse> {
  const spec = await ctx.network.spec();
  requireValidator(spec, body.on);
  const command = commandOf(body);
  const actAsNames = listOf(body.actAs);
  if (actAsNames.length === 0) throw invalid("name at least one party to act as");
  const userId = body.userId ?? SANDTABLE_USER;
  // Aliases are resolved as Sandtable's user, which may list every party. The command itself is
  // signed for the chosen user.
  const resolver = ctx.nodes.ledger(body.on, { userId: SANDTABLE_USER });
  const actAs = await resolveParties(actAsNames, body.on, ctx, resolver);
  const readAs = (await resolveParties(listOf(body.readAs), body.on, ctx, resolver)).filter((party) => !actAs.includes(party));
  const commandId = body.commandId ?? deps.newCommandId();
  const submission: Submission = { actAs, readAs, commandId, commands: [command], synchronizerId: body.synchronizerId ?? null };
  const facts = { unit: body.on, commandId, userId, actAs, readAs };

  let response: SubmitResponse;
  try {
    const update = await ctx.nodes.ledger(body.on, { userId }).submit(submission);
    response = { ...facts, outcome: "committed", update };
  } catch (error) {
    const described = describeError(error);
    if (
      error instanceof NodeError &&
      (error.reason === "rejected" || error.reason === "unauthorized" || error.reason === "not-found" || error.reason === "conflict")
    ) {
      response = { ...facts, outcome: "rejected", reason: error.reason, code: error.code, message: error.message };
    } else {
      response = { ...facts, outcome: "uncertain", reason: described.reason, message: described.message };
    }
  }
  ctx.events.publish(DEPLOY_TOPICS.submissions, { unit: body.on, commandId, outcome: response.outcome });
  ctx.log(`deploy: ${command.kind} ${command.templateId} on ${body.on} as ${userId}: ${response.outcome}`);
  return response;
}
