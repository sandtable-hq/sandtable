// CIP-103's error model: a JSON-RPC 2.0 error object with a `code` and a descriptive `message`, and
// the codes CIP-103 adopts from EIP-1193 and EIP-1474 (CIP-0103, "Error Types"; docs.canton.network
// /sdks-tools/sdks/dapp-sdk/reference/errors). The dApp SDK keeps a wallet's code when it is one of
// these (sdk-controller.ts, toFailureError with isCip103ErrorCode), so a dApp can branch on it.

export const RPC_CODES = {
  userRejected: 4001,
  unauthorized: 4100,
  unsupportedMethod: 4200,
  disconnected: 4900,
  chainDisconnected: 4901,
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  invalidInput: -32000,
  resourceNotFound: -32001,
  resourceUnavailable: -32002,
  transactionRejected: -32003,
  methodNotSupported: -32004,
  limitExceeded: -32005,
} as const;

export type RpcCode = (typeof RPC_CODES)[keyof typeof RPC_CODES];

export interface RpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export class RpcError extends Error {
  readonly code: RpcCode;
  readonly data: unknown;
  constructor(code: RpcCode, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }

  toJSON(): RpcErrorObject {
    return this.data === undefined ? { code: this.code, message: this.message } : { code: this.code, message: this.message, data: this.data };
  }
}

// Not connected: no session token, or one the wallet does not know (it was disconnected, or
// Sandtable restarted since).
export function notConnected(): RpcError {
  return new RpcError(RPC_CODES.unauthorized, "Not connected to Sandtable's wallet: call connect, and approve the connection in Sandtable's Wallet screen");
}
