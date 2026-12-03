// A delivery versus payment as an agent writes it, resolved for a DEX app: for tests, and for the web
// app's mock daemon, which has no files to read.

import { WORKFLOW_API_VERSION, type WorkflowDef } from "@sandtable/model";

export const ALLOCATION = "#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation";
export const ALLOCATION_FACTORY = "#splice-api-token-allocation-instruction-v1:Splice.Api.Token.AllocationInstructionV1:AllocationFactory";
export const DEX_TRADE = "#dex:Dex.Otc:Trade";

export function dvpWorkflow(app = "dex"): WorkflowDef {
  return {
    app,
    source: { kind: "path", path: `../${app}/workflows/dvp.json` },
    apiVersion: WORKFLOW_API_VERSION,
    id: "dvp",
    title: "Delivery versus payment",
    summary: "The venue settles a trade against two registries: the buyer's USD for the seller's bond, both or neither.",
    roles: [
      { id: "buyer", title: "Buyer" },
      { id: "seller", title: "Seller" },
      { id: "venue", title: "Venue", party: "dex-operator" },
      { id: "cash-registry", title: "Cash registry" },
      { id: "bond-registry", title: "Bond registry" },
    ],
    runs: {
      keys: [
        { template: DEX_TRADE, field: "tradeId" },
        { interface: ALLOCATION, field: "allocation.settlement.settlementRef.id" },
      ],
    },
    steps: [
      {
        id: "trade",
        title: "Trade agreed",
        summary: "The venue records the trade both sides agreed to, and asks each side to allocate its leg.",
        actor: "venue",
        create: { template: DEX_TRADE },
        visibleTo: ["buyer", "seller", "venue"],
        next: ["buyer-locks", "seller-locks"],
      },
      {
        id: "buyer-locks",
        title: "Buyer locks USD",
        summary: "The buyer allocates USD to the payment leg, and the cash registry locks the holdings until the venue settles or the allocation is released.",
        actor: "buyer",
        exercise: { interface: ALLOCATION_FACTORY, choice: "AllocationFactory_Allocate" },
        disclosed: [{ contract: "AllocationFactory", from: "cash-registry" }],
        visibleTo: ["buyer", "venue", "cash-registry"],
        next: ["settle", "usd-released"],
      },
      {
        id: "seller-locks",
        title: "Seller locks bond",
        summary: "The seller allocates the bond to the delivery leg, and the bond registry locks it until the venue settles or the allocation is released.",
        actor: "seller",
        exercise: { interface: ALLOCATION_FACTORY, choice: "AllocationFactory_Allocate" },
        disclosed: [{ contract: "AllocationFactory", from: "bond-registry" }],
        visibleTo: ["seller", "venue", "bond-registry"],
        next: ["settle", "bond-released"],
      },
      {
        id: "settle",
        title: "Venue settles",
        summary: "The venue settles both legs in one transaction, so both transfers happen or neither does. Each registry sees only its own leg.",
        actor: "venue",
        exercise: { template: DEX_TRADE, choice: "Trade_Settle" },
        visibleTo: ["buyer", "seller", "venue"],
        inside: [
          {
            id: "usd-leg",
            title: "USD leg",
            exercise: { interface: ALLOCATION, choice: "Allocation_ExecuteTransfer" },
            visibleTo: ["buyer", "seller", "venue", "cash-registry"],
            disclosed: [{ contract: "Execute-transfer context", from: "cash-registry" }],
          },
          {
            id: "bond-leg",
            title: "Bond leg",
            exercise: { interface: ALLOCATION, choice: "Allocation_ExecuteTransfer" },
            visibleTo: ["buyer", "seller", "venue", "bond-registry"],
            disclosed: [{ contract: "Execute-transfer context", from: "bond-registry" }],
          },
        ],
        next: ["settled"],
      },
      { id: "settled", title: "Settled", summary: "Each side holds the other's asset. The trade and both allocations are archived.", outcome: "success" },
      {
        id: "usd-released",
        title: "USD released",
        summary: "The buyer's USD is unlocked again: the buyer withdrew it, or the buyer, seller, and venue cancelled the allocation together.",
        outcome: "other",
        reachedBy: [
          { actor: "buyer", exercise: { interface: ALLOCATION, choice: "Allocation_Withdraw" } },
          { actor: "venue", exercise: { interface: ALLOCATION, choice: "Allocation_Cancel" } },
        ],
      },
      {
        id: "bond-released",
        title: "Bond released",
        summary: "The seller's bond is unlocked again: the seller withdrew it, or the settlement's deadline passed.",
        outcome: "other",
        reachedBy: [{ actor: "seller", exercise: { interface: ALLOCATION, choice: "Allocation_Withdraw" } }, { deadline: "settleBefore passes" }],
      },
    ],
  };
}

/**
 * The token example's registry workflows, as its repository writes them in registry/workflows: a
 * two-step transfer, a mint offer, and a burn request, all through the Token Standard V2 interfaces
 * of OpenZeppelin's CIP-112 registry.
 */
export function tokenWorkflows(app = "registry"): WorkflowDef[] {
  return [
    {
      app,
      source: { kind: "path", path: `../${app}/workflows/transfer.json` },
      ...{
        apiVersion: "sandtable-workflow/v1",
        id: "transfer",
        title: "Send DEMO",
        summary:
          "A holder sends DEMO to another holder in two steps: the registry locks the amount in a transfer instruction, and the receiver accepts it, rejects it, or the sender takes it back.",
        roles: [
          {
            id: "registry",
            title: "Registry",
            party: "registry-admin",
          },
          {
            id: "sender",
            title: "Sender",
          },
          {
            id: "receiver",
            title: "Receiver",
          },
        ],
        steps: [
          {
            id: "send",
            title: "Sender sends",
            summary:
              "The sender's wallet exercises the transfer factory on the registry's rules contract, which the registry discloses. The sender's holdings that cover the amount are locked, and a pending transfer instruction is created for the receiver.",
            actor: "sender",
            exercise: {
              interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferFactory",
              choice: "TransferFactory_Transfer",
            },
            disclosed: [
              {
                contract: "TokenRules, the transfer factory",
                from: "registry",
              },
            ],
            visibleTo: ["sender", "receiver", "registry"],
            where: [
              {
                field: "transfer.receiver.id",
                equals: "",
              },
            ],
            next: ["accept", "rejected", "withdrawn"],
          },
          {
            id: "accept",
            title: "Receiver accepts",
            summary:
              "The receiver's wallet accepts the instruction, with the locked funding the registry discloses. The locked holdings are spent, and the receiver gets a holding of the amount.",
            actor: "receiver",
            exercise: {
              interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
              choice: "TransferInstruction_Accept",
            },
            disclosed: [
              {
                contract: "The locked funding",
                from: "registry",
              },
            ],
            visibleTo: ["receiver", "sender", "registry"],
            next: ["received"],
          },
          {
            id: "received",
            title: "Received",
            summary: "The receiver holds the DEMO, and the sender holds any change from the locked holdings.",
            outcome: "success",
          },
          {
            id: "rejected",
            title: "Rejected",
            summary: "The receiver refused the DEMO, and the locked holdings are the sender's again.",
            outcome: "other",
            reachedBy: [
              {
                actor: "receiver",
                exercise: {
                  interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
                  choice: "TransferInstruction_Reject",
                },
              },
            ],
          },
          {
            id: "withdrawn",
            title: "Withdrawn",
            summary: "The sender took the DEMO back before the receiver answered, and the locked holdings are the sender's again.",
            outcome: "other",
            reachedBy: [
              {
                actor: "sender",
                exercise: {
                  interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
                  choice: "TransferInstruction_Withdraw",
                },
              },
            ],
          },
        ],
      },
    } as WorkflowDef,
    {
      app,
      source: { kind: "path", path: `../${app}/workflows/mint.json` },
      ...{
        apiVersion: "sandtable-workflow/v1",
        id: "mint",
        title: "Mint DEMO",
        summary:
          "The registry offers newly minted DEMO to a holder, as a transfer from the token standard's mint account, and the holder accepts it, rejects it, or the registry withdraws the offer.",
        roles: [
          {
            id: "registry",
            title: "Registry",
            party: "registry-admin",
          },
          {
            id: "holder",
            title: "Holder",
          },
        ],
        steps: [
          {
            id: "offer",
            title: "Registry offers a mint",
            summary:
              "The registry admin exercises TokenRules_OfferMint on its rules contract. It creates a pending transfer instruction from the mint account to the holder, which nothing funds until it is accepted.",
            actor: "registry",
            exercise: {
              template: "#openzeppelin-token-cip112-v1:OpenZeppelin.Token.Cip112.V1.Registry:TokenRules",
              choice: "TokenRules_OfferMint",
            },
            visibleTo: ["registry", "holder"],
            next: ["accept", "rejected", "withdrawn"],
          },
          {
            id: "accept",
            title: "Holder accepts",
            summary:
              "The holder's wallet accepts the offer from its own validator. No funding is locked for a mint, so nothing is disclosed, and the holder gets a new holding of the amount.",
            actor: "holder",
            exercise: {
              interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
              choice: "TransferInstruction_Accept",
            },
            visibleTo: ["holder", "registry"],
            next: ["minted"],
          },
          {
            id: "minted",
            title: "Minted",
            summary: "The holder holds the new DEMO, and the supply grew by the amount.",
            outcome: "success",
          },
          {
            id: "rejected",
            title: "Rejected",
            summary: "The holder refused the offer, and nothing was minted.",
            outcome: "other",
            reachedBy: [
              {
                actor: "holder",
                exercise: {
                  interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
                  choice: "TransferInstruction_Reject",
                },
              },
            ],
          },
          {
            id: "withdrawn",
            title: "Withdrawn",
            summary: "The registry took the offer back before the holder answered, and nothing was minted.",
            outcome: "other",
            reachedBy: [
              {
                actor: "registry",
                exercise: {
                  interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
                  choice: "TransferInstruction_Withdraw",
                },
              },
            ],
          },
        ],
      },
    } as WorkflowDef,
    {
      app,
      source: { kind: "path", path: `../${app}/workflows/burn.json` },
      ...{
        apiVersion: "sandtable-workflow/v1",
        id: "burn",
        title: "Burn DEMO",
        summary:
          "A holder asks the registry to burn DEMO by sending it to the token standard's burn account, and the registry confirms the burn, rejects it, or the holder takes the request back.",
        roles: [
          {
            id: "registry",
            title: "Registry",
            party: "registry-admin",
          },
          {
            id: "holder",
            title: "Holder",
          },
        ],
        steps: [
          {
            id: "request",
            title: "Holder asks to burn",
            summary:
              "The holder's wallet exercises the transfer factory with the burn account as the receiver, on the registry's rules contract, which the registry discloses. The holdings that cover the amount are locked, and a pending instruction waits for the registry.",
            actor: "holder",
            exercise: {
              interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferFactory",
              choice: "TransferFactory_Transfer",
            },
            disclosed: [
              {
                contract: "TokenRules, the transfer factory",
                from: "registry",
              },
            ],
            visibleTo: ["holder", "registry"],
            where: [
              {
                field: "transfer.receiver.id",
                equals: "cip-112/burn",
              },
            ],
            next: ["confirm", "rejected", "withdrawn"],
          },
          {
            id: "confirm",
            title: "Registry confirms",
            summary:
              "The registry admin accepts the instruction for the burn account from its own validator, which sees the locked holdings itself. The holdings are spent, and the supply shrinks by the amount.",
            actor: "registry",
            exercise: {
              interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
              choice: "TransferInstruction_Accept",
            },
            visibleTo: ["registry", "holder"],
            next: ["burned"],
          },
          {
            id: "burned",
            title: "Burned",
            summary: "The DEMO is gone: the holder holds only any change, and the supply shrank by the amount.",
            outcome: "success",
          },
          {
            id: "rejected",
            title: "Rejected",
            summary: "The registry refused the burn, and the locked holdings are the holder's again.",
            outcome: "other",
            reachedBy: [
              {
                actor: "registry",
                exercise: {
                  interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
                  choice: "TransferInstruction_Reject",
                },
              },
            ],
          },
          {
            id: "withdrawn",
            title: "Withdrawn",
            summary: "The holder took the request back before the registry answered, and the locked holdings are the holder's again.",
            outcome: "other",
            reachedBy: [
              {
                actor: "holder",
                exercise: {
                  interface: "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
                  choice: "TransferInstruction_Withdraw",
                },
              },
            ],
          },
        ],
      },
    } as WorkflowDef,
  ];
}
