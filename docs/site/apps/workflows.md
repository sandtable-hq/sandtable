# Workflow specs

A workflow spec describes the designed steps of one of an app's workflows: who acts in each step, what each step creates or exercises, who is expected to see it, and what it takes in disclosed. The [Workflows screen](../ui/workflows.md) draws it as a board, so a person can follow the design and see who sees what.

Agents write most workflow specs, and the format is strict so a program can write it and check it. Every template, interface, and choice is named in full. Every step has an id. The board's layout is Sandtable's, never the file's.

## Where a spec lives

A workflow spec is a JSON file kept with the app, and the app spec lists it in `workflows`, by a path relative to the app spec:

```json
{
  "apiVersion": "sandtable-app/v1",
  "app": "dex",
  "synchronizer": "global",
  "validators": [{ "id": "dex" }],
  "workflows": [{ "path": "./workflows/dvp.json" }]
}
```

A workflow spec never changes the network: adding, changing, or removing one makes no plan, and a broken one stops nothing from starting. Sandtable reads the files again whenever the Workflows screen, `workflows check`, or `workflows read` asks.

## A spec

This is a delivery versus payment, with two of its seven steps:

```json
{
  "apiVersion": "sandtable-workflow/v1",
  "id": "dvp",
  "title": "Delivery versus payment",
  "summary": "The venue settles a trade against two registries: the buyer's USD for the seller's bond, both or neither.",
  "roles": [
    { "id": "buyer", "title": "Buyer" },
    { "id": "seller", "title": "Seller" },
    { "id": "venue", "title": "Venue", "party": "dex-operator" },
    { "id": "cash-registry", "title": "Cash registry" },
    { "id": "bond-registry", "title": "Bond registry" }
  ],
  "steps": [
    {
      "id": "buyer-locks",
      "title": "Buyer locks USD",
      "summary": "The buyer allocates USD to the payment leg, and the cash registry locks the holdings.",
      "actor": "buyer",
      "exercise": {
        "interface": "#splice-api-token-allocation-instruction-v1:Splice.Api.Token.AllocationInstructionV1:AllocationFactory",
        "choice": "AllocationFactory_Allocate"
      },
      "disclosed": [{ "contract": "AllocationFactory", "from": "cash-registry" }],
      "visibleTo": ["buyer", "venue", "cash-registry"],
      "next": ["settle", "usd-released"]
    },
    {
      "id": "usd-released",
      "title": "USD released",
      "summary": "The buyer withdrew the USD, or all three cancelled the allocation.",
      "outcome": "other",
      "reachedBy": [
        {
          "actor": "buyer",
          "exercise": { "interface": "#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation", "choice": "Allocation_Withdraw" }
        }
      ]
    }
  ]
}
```

[Workflow spec fields](../reference/workflow-spec-fields.md) lists every field.

## Roles

Roles are the parts parties play, such as the buyer and the seller. They take the board's colors in the order the spec lists them. A role names no party, so one spec serves any parties: the run of a workflow binds each role to the party that acted. A role that is always the same party, such as a venue's operator, can pin it with `party`, an alias the network seeds. An app's workflows read best when the roles they share come first and in the same order in each spec, so the registry is the same color in every one of them.

## Steps and outcomes

A step is one transaction, and it names:

- `actor`, the role that submits it;
- one `create`, the template of the contract it creates, or one `exercise`, a choice on a template's contract or through an interface;
- `visibleTo`, the roles expected among its stakeholders and witnesses;
- `next`, the steps that can come after it.

It can also list `disclosed`, the contracts the command takes in disclosed, each with the app whose API serves it, and `inside`, the legs of its transaction, each with its own action and `visibleTo`. The legs are where sub-transaction privacy shows: in a settlement, each registry sees only its own leg.

An outcome is a step with `outcome`, where a run ends: `success` when the run did what the workflow is for, and `other` when it ended another way. A step leads to it through `next`, and `reachedBy` names the transactions or the deadline that reach it.

## Telling steps apart

Two steps can take the same action. In a token registry, a transfer and a burn both exercise `TransferFactory_Transfer`, and only the receiver differs; accepting, rejecting, and withdrawing are the same choices in a transfer, a mint, and a burn. When Sandtable matches the network's transactions to steps, every step after a run's first is placed by lineage: an accept consumes the instruction the run's first step created. A first step that shares its action with another step needs conditions in `where`, all of which a transaction must meet:

```json
"where": [{ "field": "transfer.receiver.id", "equals": "cip-112/burn" }]
```

`field` is a path through records. By default it is read from the choice's argument for an exercise, and from the contract created for a create; `"in": "contract"` reads the contract a choice is exercised on instead. `equals` gives one value and `oneOf` several, as the JSON Ledger API writes them: Text, Party, Int64, and Numeric as strings, Bool as `true` or `false`, and an Optional's None as `null`. Give every step that shares an action a condition, so each transaction fits one of them: the token example's transfer requires a receiver whose account id is `""`, and its burn one whose id is `cip-112/burn`.

Sandtable checks how conditions are written. It does not match transactions to steps yet, so it does not read them yet either.

## Names

A template or interface is named by its package name, `#<package-name>:<Module>:<Entity>`, which stays the same across a package's versions. Name a choice through the interface it belongs to, as the token standard's choices are, and the step matches any registry's template that implements it.

## Checks

Sandtable checks every rule before it draws a spec, and reports every problem at once, with the file and the path in it:

- The file is strict: a field the format does not have is an error, and titles and summaries are limited to what fits on the board.
- Roles, steps, and legs are declared before they are named, and step and leg ids are used once.
- A step has an actor, one action, `visibleTo`, and `next`. An outcome has none of them.
- A condition gives `equals` or `oneOf`, and a create's conditions read its contract, since a create has no choice argument.
- The flow has a first step, nothing leads into it, every step can be reached from one, and every step can still reach an outcome, so a loop needs a way out.
- Each workflow id is used once in its app. A disclosed contract comes from an app of the network, and a pinned party is an alias the network seeds.
- Each template, interface, and choice is in one of the DARs the network's seed names. A name it is not is reported with the closest names the DARs have.

`sandtable check` checks the files and rules without the daemon. `sandtable workflows check` also checks the names against the DARs.

## Writing one with an agent

Give an agent [Sandtable's MCP server](../agents/mcp.md). It can read this page and the field reference with `docs_read`, write the file in the app's folder, list it in the app spec, and run `workflows_check` until nothing is left. `workflows_read` shows a spec as Sandtable read it.
