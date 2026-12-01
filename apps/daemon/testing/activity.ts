// Ledger activity for the demo, submitted straight to the fake nodes.
//
// - The SV records validator onboarding as Splice does, with the real templates of the validator
//   lifecycle DAR: a ValidatorOnboarding for every secret it issues, and ValidatorOnboarding_Match
//   when a validator joins with it. Only the SV sees these.
// - carol, on the issuer, issues shares and cash to alice (bank-a) and bob (bank-b), who trade them:
//   a seller proposes (only the two banks see it), the buyer accepts and opens a trade the issuer
//   observes, and the issuer settles, moving shares and cash in one transaction of which each
//   validator sees only its own parties' events. Some proposals are rejected or withdrawn, carol pays
//   a dividend, and alice and bob keep private notes.
//
// The trading app is made up: "demo-trade", a package the fake nodes list but no DAR describes. The
// fake nodes do not run Daml, so its templates are names and payloads only (testkit README).

import { createHash } from "node:crypto";
import type { LedgerCommand, LedgerEvent, LedgerUpdate } from "@sandtable/model";
import { fakeDar, type FakeNodeAccess } from "@sandtable/testkit";
import type { DemoWorld } from "./world.ts";

export const TRADE_PACKAGE = { name: "demo-trade", version: "1.0.0" } as const;
export const TRADE_PACKAGE_ID = createHash("sha256").update(`${TRADE_PACKAGE.name}-${TRADE_PACKAGE.version} for Sandtable demo`).digest("hex");
export const NON_CONSUMING_CHOICES = ["Asset_Certify"];

// The made-up DAR's bytes and the one package the fake nodes list for it.
export function tradeDar(): { bytes: Uint8Array; packages: { packageId: string; name: string; version: string }[] } {
  return {
    bytes: fakeDar({ name: TRADE_PACKAGE.name, version: TRADE_PACKAGE.version, packageId: TRADE_PACKAGE_ID }),
    packages: [{ packageId: TRADE_PACKAGE_ID, name: TRADE_PACKAGE.name, version: TRADE_PACKAGE.version }],
  };
}

const T = {
  asset: `${TRADE_PACKAGE_ID}:Trade.Asset:Asset`,
  iou: `${TRADE_PACKAGE_ID}:Trade.Cash:Iou`,
  proposal: `${TRADE_PACKAGE_ID}:Trade.Dvp:TradeProposal`,
  trade: `${TRADE_PACKAGE_ID}:Trade.Dvp:Trade`,
  note: `${TRADE_PACKAGE_ID}:Trade.Notes:Note`,
};

type Alias = "alice" | "bob" | "carol";

interface Holding {
  cid: string;
  owner: string;
  symbol: string;
  quantity: number;
}

interface Cash {
  cid: string;
  owner: string;
  amount: number;
}

export interface ActivityOptions {
  nodes: FakeNodeAccess;
  world: DemoWorld;
  // Validator onboarding contracts on the SV, when the lifecycle DAR has them.
  onboardingTemplate: string | null;
}

// Decimal as the JSON Ledger API writes it.
const decimal = (value: number): string => value.toFixed(10);
// Time as the JSON Ledger API writes it: UTC with microseconds.
const iso = (ms: number): string => new Date(ms).toISOString().replace(/Z$/, "000Z");
const short = (id: string): string => `${id.slice(0, 12)}…`;

export class Activity {
  readonly #nodes: FakeNodeAccess;
  readonly #world: DemoWorld;
  readonly #onboarding: string | null;
  // Secret to the ValidatorOnboarding contract that offers it.
  readonly #offers = new Map<string, string>();
  #parties: Record<Alias, string> | null = null;
  #units: Record<Alias, string> | null = null;
  #holdings: Holding[] = [];
  #cash: Cash[] = [];
  #commands = 0;
  #transactions = 0;
  #trickleStep = 0;
  #price = 41.2;
  // The trade the trickle is in the middle of.
  #pending: Pending | null = null;

  constructor(options: ActivityOptions) {
    this.#nodes = options.nodes;
    this.#world = options.world;
    this.#onboarding = options.onboardingTemplate;
  }

  get transactions(): number {
    return this.#transactions;
  }

  // -------------------------------------------------------------------------------------------
  // Onboarding, on the SV

  // The SV issued a secret: it offers it in a ValidatorOnboarding that expires in an hour.
  secretIssued(secret: string): void {
    if (this.#onboarding === null) return;
    const sv = this.#svParty();
    const update = this.#submit(
      this.#nodes.svUnit,
      [sv],
      [{ kind: "create", templateId: this.#onboarding, arguments: { sv, candidateSecret: secret, expiresAt: iso(Date.now() + 3_600_000) } }],
      "onboarding-offer",
    );
    const cid = created(update, this.#onboarding)[0]?.contractId;
    if (cid !== undefined) this.#offers.set(secret, cid);
  }

  // A validator joined with the secret: the SV matches the offer.
  validatorOnboarded(unit: string, secret: string): void {
    const cid = this.#offers.get(secret);
    if (this.#onboarding === null || cid === undefined) return;
    this.#offers.delete(secret);
    const validator = this.#nodes.operatorPartyOf(unit);
    this.#submit(
      this.#nodes.svUnit,
      [this.#svParty()],
      [
        {
          kind: "exercise",
          templateId: this.#onboarding,
          contractId: cid,
          choice: "ValidatorOnboarding_Match",
          argument: { providedSecret: secret, validator },
        },
      ],
      "onboarding-match",
    );
  }

  // A secret issued for a validator that has not joined yet: its offer stays open.
  openOffer(): void {
    if (this.#onboarding === null) return;
    const sv = this.#svParty();
    this.#submit(
      this.#nodes.svUnit,
      [sv],
      [
        {
          kind: "create",
          templateId: this.#onboarding,
          arguments: { sv, candidateSecret: this.#nodes.issueSecret(), expiresAt: iso(Date.now() + 86_400_000) },
        },
      ],
      "onboarding-offer",
    );
  }

  // A secret issued for a validator that never came: its offer expires.
  expiredOffer(): void {
    if (this.#onboarding === null) return;
    const sv = this.#svParty();
    const update = this.#submit(
      this.#nodes.svUnit,
      [sv],
      [
        {
          kind: "create",
          templateId: this.#onboarding,
          arguments: { sv, candidateSecret: `expired-${this.#nodes.issueSecret()}`, expiresAt: iso(Date.now() + 60_000) },
        },
      ],
      "onboarding-offer",
    );
    const cid = created(update, this.#onboarding)[0]?.contractId;
    if (cid !== undefined)
      this.#submit(
        this.#nodes.svUnit,
        [sv],
        [{ kind: "exercise", templateId: this.#onboarding, contractId: cid, choice: "ValidatorOnboarding_Expire", argument: {} }],
        "onboarding-expire",
      );
  }

  // -------------------------------------------------------------------------------------------
  // The trading story

  // The parties the seed allocated, by alias, and the validators that host them.
  useParties(parties: Record<Alias, string>, units: Record<Alias, string>): void {
    this.#parties = parties;
    this.#units = units;
  }

  // About forty transactions between the three parties.
  story(): void {
    const { alice, bob, carol } = this.#p();
    // Issuance: shares and cash, each seen by the issuer and the owner's validator.
    this.#issue(alice, "ACME", 500, "Acme Corp. ordinary shares");
    this.#issue(alice, "GLOBEX", 250, "Globex Corporation class A");
    this.#issue(bob, "INITECH", 1000, "Initech Inc. common stock");
    this.#mint([{ owner: bob, amount: 250_000 }]);
    this.#mint([{ owner: alice, amount: 40_000 }]);
    // An audit only the issuer sees: a choice that does not archive the asset.
    const acme = this.#holding(alice, "ACME", 1);
    if (acme !== undefined)
      this.#submit(
        "carol",
        [carol],
        [
          {
            kind: "exercise",
            templateId: T.asset,
            contractId: acme.cid,
            choice: "Asset_Certify",
            argument: { reference: "AUD-2026-118", certifiedAt: iso(Date.now()) },
          },
        ],
        "certify",
      );

    this.#note(alice, "Rebalancing: trim ACME below 300 by Friday");
    this.#trade(alice, bob, "ACME", 100, 41.2, "settle");
    this.#trade(alice, bob, "GLOBEX", 50, 18.75, "settle");
    this.#trade(bob, alice, "INITECH", 200, 7.1, "settle");
    this.#trade(alice, bob, "ACME", 150, 40.95, "reject");
    const memo = this.#note(bob, "Ask carol about the INITECH lock-up");
    this.#trade(bob, alice, "ACME", 30, 42, "settle");
    this.#trade(alice, bob, "GLOBEX", 25, 19.1, "withdraw");
    if (memo !== null)
      this.#submit("bob", [bob], [{ kind: "exercise", templateId: T.note, contractId: memo, choice: "Archive", argument: {} }], "note-archive");
    this.#dividend("ACME", 0.35);
    this.#trade(bob, alice, "INITECH", 300, 7.05, "settle");
    this.#trade(alice, bob, "ACME", 60, 41.5, "settle");
    this.#note(alice, "ACME position now within limits");
  }

  // One step of a trade between alice and bob: propose, then accept, then settle (or reject when the
  // issuer or a bank does not answer). Called on a timer, so the screens have something new.
  trickle(up: readonly string[]): void {
    const { alice, bob } = this.#p();
    const units = this.#u();
    const sellerIsAlice = Math.floor(this.#trickleStep / 3) % 2 === 0;
    const [seller, buyer] = sellerIsAlice ? [alice, bob] : [bob, alice];
    const sellerAlias: Alias = sellerIsAlice ? "alice" : "bob";
    const buyerAlias: Alias = sellerIsAlice ? "bob" : "alice";
    if (!up.includes(units[sellerAlias]) || !up.includes(units[buyerAlias])) return;
    const step = this.#trickleStep % 3;
    this.#trickleStep += 1;
    this.#price = Math.max(35, Math.min(48, this.#price + (Math.random() - 0.5) * 0.8));
    if (step === 0) {
      this.#pending = this.#propose(seller, buyer, "ACME", 10, Number(this.#price.toFixed(2)));
      return;
    }
    const pending = this.#pending;
    if (pending === null) return;
    if (step === 1) {
      if (!up.includes(units.carol)) {
        this.#submit(
          buyerAlias,
          [buyer],
          [
            {
              kind: "exercise",
              templateId: T.proposal,
              contractId: pending.proposal,
              choice: "TradeProposal_Reject",
              argument: { reason: "The issuer cannot settle now" },
            },
          ],
          "reject",
        );
        this.#pending = null;
        this.#trickleStep += 1;
        return;
      }
      this.#pending = this.#accept(pending);
      return;
    }
    if (pending.trade !== null && up.includes(units.carol)) this.#settle(pending);
    this.#pending = null;
  }

  // -------------------------------------------------------------------------------------------

  #p(): Record<Alias, string> {
    if (this.#parties === null) throw new Error("the parties are not known yet");
    return this.#parties;
  }

  #u(): Record<Alias, string> {
    if (this.#units === null) throw new Error("the parties are not known yet");
    return this.#units;
  }

  #svParty(): string {
    const party = this.#nodes.operatorPartyOf(this.#nodes.svUnit);
    if (party === null) throw new Error("the SV has no operator party");
    return party;
  }

  #unitOf(party: string): string {
    const parties = this.#p();
    const alias = (Object.keys(parties) as Alias[]).find((name) => parties[name] === party);
    if (alias === undefined) throw new Error(`${party} is not one of the demo's parties`);
    return this.#u()[alias];
  }

  // Submits as a party's validator, or as a unit named directly.
  #submit(on: Alias | string, actAs: string[], commands: LedgerCommand[], label: string): LedgerUpdate {
    const unit = on === "alice" || on === "bob" || on === "carol" ? this.#u()[on] : on;
    this.#commands += 1;
    const update = this.#nodes.submitAs(unit, { actAs, commands, commandId: `demo-${label}-${this.#commands}` });
    this.#transactions += 1;
    this.#world.paidTraffic(unit, update.header.paidTrafficCost ?? 0);
    this.#world.log(
      "canton",
      "INFO",
      `participant ${unit}: ${label}: transaction ${short(update.header.updateId)} accepted, ${commands.length} command${commands.length === 1 ? "" : "s"}, offset ${update.header.offset}`,
      "c.d.c.participant.protocol.TransactionProcessor",
    );
    for (const event of update.events) {
      if (event.kind === "created" && event.templateId === T.asset) {
        const payload = event.payload as { owner: string; symbol: string; quantity: string };
        this.#holdings.push({ cid: event.contractId, owner: payload.owner, symbol: payload.symbol, quantity: Number(payload.quantity) });
      }
      if (event.kind === "created" && event.templateId === T.iou) {
        const payload = event.payload as { owner: string; amount: string };
        this.#cash.push({ cid: event.contractId, owner: payload.owner, amount: Number(payload.amount) });
      }
      if (event.kind === "exercised" && event.consuming) {
        this.#holdings = this.#holdings.filter((holding) => holding.cid !== event.contractId);
        this.#cash = this.#cash.filter((cash) => cash.cid !== event.contractId);
      }
    }
    return update;
  }

  #issue(owner: string, symbol: string, quantity: number, description: string): void {
    const { carol } = this.#p();
    this.#submit(
      "carol",
      [carol],
      [{ kind: "create", templateId: T.asset, arguments: { issuer: carol, owner, symbol, quantity: decimal(quantity), description } }],
      "issue",
    );
  }

  #mint(lines: { owner: string; amount: number }[], label = "mint"): void {
    const { carol } = this.#p();
    this.#submit(
      "carol",
      [carol],
      lines.map((line) => ({
        kind: "create",
        templateId: T.iou,
        arguments: { issuer: carol, owner: line.owner, currency: "USD", amount: decimal(line.amount) },
      })),
      label,
    );
  }

  #dividend(symbol: string, perShare: number): void {
    const holders = new Map<string, number>();
    for (const holding of this.#holdings) if (holding.symbol === symbol) holders.set(holding.owner, (holders.get(holding.owner) ?? 0) + holding.quantity);
    this.#mint(
      [...holders].map(([owner, quantity]) => ({ owner, amount: Math.round(quantity * perShare * 100) / 100 })),
      "dividend",
    );
  }

  #note(owner: string, text: string): string | null {
    const update = this.#submit(
      this.#unitOf(owner),
      [owner],
      [{ kind: "create", templateId: T.note, arguments: { owner, text, createdAt: iso(Date.now()) } }],
      "note",
    );
    return created(update, T.note)[0]?.contractId ?? null;
  }

  #holding(owner: string, symbol: string, quantity: number): Holding | undefined {
    return this.#holdings
      .filter((holding) => holding.owner === owner && holding.symbol === symbol && holding.quantity >= quantity)
      .sort((a, b) => b.quantity - a.quantity)[0];
  }

  #propose(seller: string, buyer: string, symbol: string, quantity: number, price: number): Pending | null {
    const asset = this.#holding(seller, symbol, quantity);
    if (asset === undefined) return null;
    const update = this.#submit(
      this.#unitOf(seller),
      [seller],
      [
        {
          kind: "create",
          templateId: T.proposal,
          arguments: { seller, buyer, symbol, quantity: decimal(quantity), price: decimal(price), currency: "USD", asset: asset.cid },
        },
      ],
      "propose",
    );
    const proposal = created(update, T.proposal)[0]?.contractId;
    return proposal === undefined ? null : { seller, buyer, symbol, quantity, price, asset: asset.cid, proposal, trade: null, payment: null };
  }

  #accept(pending: Pending): Pending {
    const { carol } = this.#p();
    const total = pending.quantity * pending.price;
    const payment = this.#cash.filter((cash) => cash.owner === pending.buyer && cash.amount >= total).sort((a, b) => b.amount - a.amount)[0];
    if (payment === undefined) {
      this.#submit(
        this.#unitOf(pending.buyer),
        [pending.buyer],
        [{ kind: "exercise", templateId: T.proposal, contractId: pending.proposal, choice: "TradeProposal_Reject", argument: { reason: "Not enough cash" } }],
        "reject",
      );
      return { ...pending, trade: null };
    }
    const update = this.#submit(
      this.#unitOf(pending.buyer),
      [pending.buyer],
      [
        { kind: "exercise", templateId: T.proposal, contractId: pending.proposal, choice: "TradeProposal_Accept", argument: { payment: payment.cid } },
        {
          kind: "create",
          templateId: T.trade,
          arguments: {
            issuer: carol,
            seller: pending.seller,
            buyer: pending.buyer,
            symbol: pending.symbol,
            quantity: decimal(pending.quantity),
            price: decimal(pending.price),
            currency: "USD",
            asset: pending.asset,
            payment: payment.cid,
          },
        },
      ],
      "accept",
    );
    return { ...pending, trade: created(update, T.trade)[0]?.contractId ?? null, payment: payment.cid };
  }

  #settle(pending: Pending): void {
    const { carol } = this.#p();
    const asset = this.#holdings.find((holding) => holding.cid === pending.asset);
    const payment = this.#cash.find((cash) => cash.cid === pending.payment);
    if (pending.trade === null || asset === undefined || payment === undefined) return;
    const total = Math.round(pending.quantity * pending.price * 100) / 100;
    const commands: LedgerCommand[] = [
      { kind: "exercise", templateId: T.trade, contractId: pending.trade, choice: "Trade_Settle", argument: {} },
      { kind: "exercise", templateId: T.asset, contractId: asset.cid, choice: "Asset_Transfer", argument: { quantity: decimal(pending.quantity) } },
      {
        kind: "create",
        templateId: T.asset,
        arguments: { issuer: carol, owner: pending.buyer, symbol: pending.symbol, quantity: decimal(pending.quantity), description: "" },
      },
    ];
    if (asset.quantity > pending.quantity)
      commands.push({
        kind: "create",
        templateId: T.asset,
        arguments: { issuer: carol, owner: pending.seller, symbol: pending.symbol, quantity: decimal(asset.quantity - pending.quantity), description: "" },
      });
    commands.push(
      { kind: "exercise", templateId: T.iou, contractId: payment.cid, choice: "Iou_Transfer", argument: { amount: decimal(total) } },
      { kind: "create", templateId: T.iou, arguments: { issuer: carol, owner: pending.seller, currency: "USD", amount: decimal(total) } },
    );
    if (payment.amount > total)
      commands.push({
        kind: "create",
        templateId: T.iou,
        arguments: { issuer: carol, owner: pending.buyer, currency: "USD", amount: decimal(payment.amount - total) },
      });
    this.#submit("carol", [carol], commands, "settle");
  }

  #trade(seller: string, buyer: string, symbol: string, quantity: number, price: number, outcome: "settle" | "reject" | "withdraw"): void {
    const pending = this.#propose(seller, buyer, symbol, quantity, price);
    if (pending === null) return;
    if (outcome === "reject") {
      this.#submit(
        this.#unitOf(buyer),
        [buyer],
        [{ kind: "exercise", templateId: T.proposal, contractId: pending.proposal, choice: "TradeProposal_Reject", argument: { reason: "Price too high" } }],
        "reject",
      );
      return;
    }
    if (outcome === "withdraw") {
      this.#submit(
        this.#unitOf(seller),
        [seller],
        [{ kind: "exercise", templateId: T.proposal, contractId: pending.proposal, choice: "TradeProposal_Withdraw", argument: {} }],
        "withdraw",
      );
      return;
    }
    this.#settle(this.#accept(pending));
  }
}

interface Pending {
  seller: string;
  buyer: string;
  symbol: string;
  quantity: number;
  price: number;
  asset: string;
  proposal: string;
  trade: string | null;
  payment: string | null;
}

function created(update: LedgerUpdate, templateId: string): Extract<LedgerEvent, { kind: "created" }>[] {
  return update.events.filter((event): event is Extract<LedgerEvent, { kind: "created" }> => event.kind === "created" && event.templateId === templateId);
}
