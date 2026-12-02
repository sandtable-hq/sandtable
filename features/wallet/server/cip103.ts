// The dApp API's request shapes, read from a JSON-RPC request's params, and the answers' shapes
// (openrpc-dapp-api.json at canton-network/wallet 69b01e5: JsPrepareSubmissionRequest, Command,
// DisclosedContract, LedgerApiRequest, SignMessageRequest, Wallet, StatusEvent, ConnectResult,
// Network, TxChangedEvent). Commands are opaque to the dApp API ("inner shape is defined by the
// Canton Ledger API"): they are passed to the JSON Ledger API as they are, so only what a summary
// needs is read here.

import { z } from "zod";
import type { CommandSummary } from "../shared/types.ts";
import { RPC_CODES, RpcError } from "./errors.ts";

// A command atom: exactly one of the JSON Ledger API's four command kinds, whose payload is an
// object (openrpc-dapp-api.json, Command).
const COMMAND_KINDS = {
  CreateCommand: "create",
  ExerciseCommand: "exercise",
  CreateAndExerciseCommand: "create-and-exercise",
  ExerciseByKeyCommand: "exercise-by-key",
} as const satisfies Record<string, CommandSummary["kind"]>;

const payload = z.record(z.string(), z.unknown());
const CommandSchema = z.union([
  z.strictObject({ CreateCommand: payload }),
  z.strictObject({ ExerciseCommand: payload }),
  z.strictObject({ CreateAndExerciseCommand: payload }),
  z.strictObject({ ExerciseByKeyCommand: payload }),
]);

const party = z.string().min(1);

// Fields the JSON Ledger API's JsCommands has under the same names. Fields the dApp API does not
// define are dropped, so a dApp cannot set the user id or anything the dApp API leaves out.
export const PrepareExecuteSchema = z.object({
  commandId: z.string().min(1).max(255).optional(),
  commands: z.array(CommandSchema).min(1),
  actAs: z.array(party).optional(),
  readAs: z.array(party).optional(),
  disclosedContracts: z
    .array(
      z.object({
        templateId: z.string().optional(),
        contractId: z.string().optional(),
        createdEventBlob: z.string().min(1),
        synchronizerId: z.string().optional(),
      }),
    )
    .optional(),
  synchronizerId: z.string().min(1).optional(),
  packageIdSelectionPreference: z.array(z.string()).optional(),
});
export type PrepareExecuteParams = z.infer<typeof PrepareExecuteSchema>;

// requestMethod is lowercase in the OpenRPC document; the dApp SDK's own guide writes "GET", so the
// case is not held against a dApp. `headers` is in CIP-103's amended text and not in the OpenRPC
// document: it is accepted and not forwarded, because the wallet alone says who the request acts as.
export const LedgerApiSchema = z.object({
  requestMethod: z
    .string()
    .transform((method) => method.toLowerCase())
    .pipe(z.enum(["get", "post", "put", "patch", "delete"])),
  resource: z.string().min(1),
  body: z.unknown().optional(),
  query: z.record(z.string(), z.unknown()).optional(),
  path: z.record(z.string(), z.unknown()).optional(),
  headers: z.record(z.string(), z.unknown()).optional(),
});
export type LedgerApiParams = z.infer<typeof LedgerApiSchema>;

export const SignMessageSchema = z.object({ message: z.string() });

// A method's single parameter, however the client wrote it: by name as the object itself (what the
// dApp SDK's HttpTransport sends: `params: { commands, … }`), by position as `[object]`, or wrapped
// in the parameter's OpenRPC name, `{ params: object }`, as docs.canton.network's cURL examples do.
export function singleParam(params: unknown): unknown {
  if (Array.isArray(params)) return params.length === 1 ? params[0] : params;
  if (typeof params === "object" && params !== null) {
    const keys = Object.keys(params);
    const inner = (params as Record<string, unknown>)["params"];
    if (keys.length === 1 && keys[0] === "params" && typeof inner === "object" && inner !== null && !Array.isArray(inner)) return inner;
  }
  return params;
}

export function parseParams<T>(schema: z.ZodType<T>, params: unknown, method: string): T {
  const result = schema.safeParse(singleParam(params));
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
  throw new RpcError(RPC_CODES.invalidParams, `Invalid params for ${method}${where}: ${issue?.message ?? "not what the method takes"}`);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function bytesOf(value: unknown): number {
  return value === undefined ? 0 : new TextEncoder().encode(JSON.stringify(value)).length;
}

// What each command does, for the person to read before approving it.
export function summarize(commands: readonly unknown[]): CommandSummary[] {
  return commands.map((item) => {
    const [key, inner] = Object.entries(item as Record<string, Record<string, unknown>>)[0] ?? ["", {}];
    const kind = COMMAND_KINDS[key as keyof typeof COMMAND_KINDS];
    const templateId = text(inner["templateId"]) ?? "(no template id)";
    if (kind === "create") return { kind, templateId, choice: null, contractId: null, argumentsBytes: bytesOf(inner["createArguments"]) };
    if (kind === "exercise")
      return { kind, templateId, choice: text(inner["choice"]), contractId: text(inner["contractId"]), argumentsBytes: bytesOf(inner["choiceArgument"]) };
    if (kind === "create-and-exercise")
      return {
        kind,
        templateId,
        choice: text(inner["choice"]),
        contractId: null,
        argumentsBytes: bytesOf(inner["createArguments"]) + bytesOf(inner["choiceArgument"]),
      };
    return {
      kind: "exercise-by-key",
      templateId,
      choice: text(inner["choice"]),
      contractId: null,
      argumentsBytes: bytesOf(inner["contractKey"]) + bytesOf(inner["choiceArgument"]),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Answers

export interface ConnectResult {
  isConnected: boolean;
  reason?: string;
  isNetworkConnected: boolean;
  networkReason?: string;
  userUrl?: string;
}

export interface Network {
  networkId: string;
}

export interface ProviderInfo {
  id: string;
  version: string;
  providerType: "remote";
  url?: string;
  userUrl?: string;
}

export interface StatusEvent {
  provider: ProviderInfo;
  connection: ConnectResult;
  network?: Network;
  session?: { accessToken: string; userId: string };
}

// openrpc-dapp-api.json, Wallet. A local party's namespace is its participant's, after "::", and
// the Wallet Gateway gives a participant-hosted wallet that namespace as its public key
// (wallet-gateway/remote/src/ledger/wallet-allocation/signing-providers/internal-wallet-allocator.ts).
export interface Account {
  primary: boolean;
  partyId: string;
  status: "allocated";
  hint: string;
  publicKey: string;
  namespace: string;
  networkId: string;
  signingProviderId: string;
}

export type TxChangedEvent =
  | { status: "pending"; commandId: string }
  | { status: "executed"; commandId: string; payload: { updateId: string; completionOffset: number } }
  | { status: "failed"; commandId: string; error: { code: number; message: string; data?: unknown } };

export function namespaceOf(partyId: string): string {
  const at = partyId.indexOf("::");
  return at === -1 ? "" : partyId.slice(at + 2);
}
