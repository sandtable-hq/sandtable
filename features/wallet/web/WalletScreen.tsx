// The Wallet screen under /wallet: Sandtable's CIP-103 wallet for the dApps you test. The endpoint to
// give a dApp, what waits for your approval, the dApps connected, the transactions they ran, and the
// accounts. Every decision here goes through routes for your session only: an agent never approves.

import { useEffect, useState } from "react";
import type { AppFilter, ScreenProps, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  CopyButton,
  EmptyState,
  Id,
  KeyValue,
  PageHeader,
  SelectField,
  Skeleton,
  Statement,
  SwitchField,
  Table,
  useToast,
  type Column,
} from "@sandtable/ui";
import { walletRoutes, WALLET_TOPICS } from "../shared/routes.ts";
import type { ConnectedDapp, PendingRequest, WalletAccount, WalletStatus, WalletTransaction } from "../shared/types.ts";
import {
  accountsByApp,
  appOfAccount,
  transactionsOfApps,
  AUTO_APPROVE_TEXT,
  accountOptions,
  accountText,
  ago,
  approveStatement,
  commandText,
  dappState,
  endpointBadge,
  originText,
  sdkSnippet,
  timeLeft,
  transactionBadge,
  updatePath,
} from "./view.ts";
import styles from "./Wallet.module.css";

const KEY = "wallet/status";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The time now, again every second, for the time a request has left.
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function WalletScreen({ ctx }: ScreenProps) {
  const status = ctx.useQuery(KEY, (signal) => ctx.api.call(walletRoutes.status, { signal }));
  const { events, cache } = ctx;
  useEffect(() => events.subscribe(WALLET_TOPICS.status, (data) => cache.set(KEY, data as WalletStatus)), [events, cache]);
  const now = useNow();
  const filter = ctx.useAppFilter();
  const data = status.data;
  const badge = data === undefined ? null : endpointBadge(data.endpoint);

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Wallet"
        description="An optional CIP-103 wallet for the dApps you test on this network. It acts as the parties your spec seeds, and runs nothing until you approve it here."
        badge={badge === null ? undefined : <Badge tone={badge.tone}>{badge.label}</Badge>}
      />
      {status.status === "error" ? (
        <Callout tone="unknown" title="The wallet is unknown" actions={<Button onClick={status.refetch}>Read again</Button>}>
          {messageOf(status.error)}
          {data === undefined ? null : " What follows is what it said last."}
        </Callout>
      ) : null}
      {data === undefined ? (
        <Card title="Endpoint">
          <div className={styles.loading}>
            <Skeleton height="1.25rem" />
            <Skeleton height="1.25rem" width="60%" />
          </div>
        </Card>
      ) : (
        <>
          <RequestsCard ctx={ctx} status={data} now={now} />
          <EndpointCard status={data} />
          <DappsCard ctx={ctx} status={data} now={now} />
          <TransactionsCard ctx={ctx} status={data} now={now} filter={filter} />
          <AccountsCard status={data} filter={filter} />
        </>
      )}
      <HowItWorks />
    </div>
  );
}

function EndpointCard({ status }: { status: WalletStatus }) {
  const { endpoint } = status;
  return (
    <Card title="Endpoint" description="Point a dApp at this URL as a remote wallet. It stays the same when Sandtable restarts.">
      <div className={styles.stack}>
        {endpoint.url === null ? (
          <p className={styles.lead}>The wallet has no address yet.</p>
        ) : (
          <div className={styles.urlRow}>
            <span className={styles.url}>{endpoint.url}</span>
            <CopyButton text={endpoint.url} what="the wallet's URL" label="Copy" variant="secondary" />
          </div>
        )}
        {endpoint.problem === null ? null : (
          <Callout
            tone={endpoint.state === "listening" ? "warn" : "danger"}
            title={endpoint.state === "listening" ? "Its port is not kept" : "dApps cannot reach the wallet"}
          >
            {endpoint.problem}
          </Callout>
        )}
        <KeyValue
          layout="inline"
          items={[
            { label: "Network id", value: status.networkId, mono: true },
            { label: "Lets in", value: "pages on this machine's loopback addresses: the apps' gateways and your dev servers" },
          ]}
        />
        {endpoint.url === null ? null : (
          <div className={styles.code}>
            <pre tabIndex={0} aria-label="Adding Sandtable's wallet with the dApp SDK">
              {sdkSnippet(endpoint.url)}
            </pre>
            <CopyButton text={sdkSnippet(endpoint.url)} what="the dApp SDK snippet" label="Copy" variant="secondary" className={styles.copy} />
          </div>
        )}
      </div>
    </Card>
  );
}

function RequestsCard({ ctx, status, now }: { ctx: WebContext; status: WalletStatus; now: number }) {
  if (status.requests.length === 0)
    return (
      <Card title="Waiting for you">
        <EmptyState
          compact
          icon="check-circle"
          title="Nothing waits"
          description="When a dApp asks to connect, or sends a transaction, it waits here until you approve or reject it."
        />
      </Card>
    );
  return (
    <Card title="Waiting for you" description="Each request waits 5 minutes, as long as the dApp SDK waits for it. Then it expires and nothing runs.">
      <ul className={styles.requests}>
        {status.requests.map((request) => (
          <li key={request.id}>
            <RequestItem ctx={ctx} request={request} accounts={status.accounts} now={now} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function RequestItem({ ctx, request, accounts, now }: { ctx: WebContext; request: PendingRequest; accounts: readonly WalletAccount[]; now: number }) {
  const toast = useToast();
  const options = accountOptions(accounts);
  const [primary, setPrimary] = useState<string>(options[0]?.value ?? "");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);

  async function decide(action: "approve" | "reject"): Promise<void> {
    setBusy(action);
    try {
      const answer =
        action === "approve"
          ? await ctx.api.call(walletRoutes.approve, { params: { id: request.id }, body: request.kind === "connect" && primary !== "" ? { primary } : {} })
          : await ctx.api.call(walletRoutes.reject, { params: { id: request.id } });
      ctx.cache.set(KEY, answer);
    } catch (error) {
      toast.show({ title: action === "approve" ? "Not approved" : "Not rejected", body: messageOf(error), tone: "danger" });
      ctx.cache.invalidate(KEY);
    } finally {
      setBusy(null);
    }
  }

  const head = (
    <div className={styles.requestHead}>
      <p className={styles.requestTitle}>
        {request.kind === "connect" ? "Connect" : "Transaction"} · {originText(request.origin)}
      </p>
      <span className={styles.muted}>{timeLeft(request.expiresAt, now)}</span>
    </div>
  );
  const buttons = (
    <>
      <Button
        variant="primary"
        icon="check"
        busy={busy === "approve"}
        disabled={busy !== null || (request.kind === "connect" && options.length === 0)}
        onClick={() => void decide("approve")}
      >
        Approve
      </Button>
      <Button icon="x" busy={busy === "reject"} disabled={busy !== null} onClick={() => void decide("reject")}>
        Reject
      </Button>
    </>
  );

  if (request.kind === "connect")
    return (
      <div className={styles.request}>
        {head}
        {options.length === 0 ? (
          <Callout tone="warn" title="No account to connect yet">
            The wallet's accounts are the seed users with a primary party, once the network has allocated their parties. Bring the network up, then approve.
          </Callout>
        ) : null}
        <Statement>{approveStatement(request)}</Statement>
        <div className={styles.actions}>
          {options.length === 0 ? null : (
            <SelectField label="Primary account" value={primary} onChange={(event) => setPrimary(event.target.value)} options={options} />
          )}
          {buttons}
        </div>
      </div>
    );

  return (
    <div className={styles.request}>
      {head}
      <KeyValue
        layout="inline"
        items={[
          { label: "As", value: accountText(request.account) },
          {
            label: "Acting as",
            value: request.actAs.map((party, index) => (
              <span key={party}>
                {index > 0 ? ", " : null}
                <Id value={party} what="the party id" />
              </span>
            )),
          },
          { label: "Command id", value: request.commandId, mono: true },
          ...(request.readAs.length === 0 ? [] : [{ label: "Reads as", value: `${request.readAs.length} more parties` }]),
          ...(request.disclosedContracts === 0 ? [] : [{ label: "Disclosed contracts", value: String(request.disclosedContracts) }]),
        ]}
      />
      <ul className={styles.commands} aria-label="Commands">
        {request.commands.map((command, index) => (
          <li key={index}>{commandText(command)}</li>
        ))}
      </ul>
      <Statement>{approveStatement(request)}</Statement>
      <div className={styles.actions}>{buttons}</div>
    </div>
  );
}

function DappsCard({ ctx, status, now }: { ctx: WebContext; status: WalletStatus; now: number }) {
  if (status.dapps.length === 0)
    return (
      <Card title="Connected dApps">
        <EmptyState
          compact
          icon="plug"
          title="No dApp is connected"
          description="Give a dApp the URL above. When it connects, you approve it here, and it shows in this list until it disconnects or Sandtable stops."
        />
      </Card>
    );
  return (
    <Card title="Connected dApps" description="Connections last until the dApp disconnects, you disconnect it, or Sandtable stops.">
      <ul className={styles.dapps}>
        {status.dapps.map((dapp) => (
          <li key={dapp.id}>
            <DappItem ctx={ctx} dapp={dapp} accounts={status.accounts} now={now} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DappItem({ ctx, dapp, accounts, now }: { ctx: WebContext; dapp: ConnectedDapp; accounts: readonly WalletAccount[]; now: number }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const options = accountOptions(accounts);

  async function change(run: () => Promise<WalletStatus>, failed: string): Promise<void> {
    setBusy(true);
    try {
      ctx.cache.set(KEY, await run());
    } catch (error) {
      toast.show({ title: failed, body: messageOf(error), tone: "danger" });
      ctx.cache.invalidate(KEY);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.dapp}>
      <div className={styles.requestHead}>
        <p className={styles.requestTitle}>{originText(dapp.origin)}</p>
        <Button
          size="sm"
          variant="ghost"
          icon="x"
          disabled={busy}
          onClick={() => void change(() => ctx.api.call(walletRoutes.disconnect, { params: { id: dapp.id } }), "Not disconnected")}
        >
          Disconnect
        </Button>
      </div>
      <KeyValue
        layout="inline"
        items={[
          { label: "State", value: dappState(dapp) },
          { label: "Connected", value: ago(dapp.connectedAt, now) },
        ]}
      />
      <div className={styles.actions}>
        <SelectField
          label="Primary account"
          value={dapp.primary}
          disabled={busy}
          onChange={(event) =>
            void change(
              () => ctx.api.call(walletRoutes.settings, { params: { id: dapp.id }, body: { primary: event.target.value } }),
              "Primary account not changed",
            )
          }
          options={options.some((option) => option.value === dapp.primary) ? options : [{ value: dapp.primary, label: dapp.primary }, ...options]}
        />
      </div>
      <SwitchField
        label="Approve its transactions without asking until Sandtable stops"
        hint={AUTO_APPROVE_TEXT}
        checked={dapp.autoApprove}
        disabled={busy}
        onChange={(event) =>
          void change(
            () => ctx.api.call(walletRoutes.settings, { params: { id: dapp.id }, body: { autoApprove: event.target.checked } }),
            "Setting not changed",
          )
        }
      />
    </div>
  );
}

function TransactionsCard({ ctx, status, now, filter }: { ctx: WebContext; status: WalletStatus; now: number; filter: AppFilter }) {
  const columns: Column<WalletTransaction>[] = [
    { id: "when", header: "When", width: "7rem", cell: (tx) => <time dateTime={tx.createdAt}>{ago(tx.createdAt, now)}</time> },
    {
      id: "what",
      header: "Commands",
      cell: (tx) => (
        <div>
          {tx.commands.map((command, index) => (
            <div key={index}>{commandText(command)}</div>
          ))}
          <div className={styles.muted}>
            {originText(tx.origin)}
            {tx.autoApproved ? " · auto-approved" : ""}
          </div>
        </div>
      ),
    },
    { id: "as", header: "As", width: "12rem", dropWhenNarrow: true, cell: (tx) => accountText(tx.account) },
    {
      id: "state",
      header: "Outcome",
      width: "16rem",
      cell: (tx) => {
        const badge = transactionBadge(tx.state);
        return (
          <div>
            <Badge tone={badge.tone} size="sm">
              {badge.label}
            </Badge>
            {tx.state === "executed" && tx.updateId !== null ? (
              <div>
                <ButtonLink href={updatePath(tx.account.unit, tx.updateId)} size="sm" variant="ghost" onNavigate={(to) => ctx.navigate(to)}>
                  Update {tx.updateId.slice(0, 12)}…
                </ButtonLink>
              </div>
            ) : null}
            {tx.error === null ? null : (
              <div className={styles.error}>
                {tx.error.message} ({tx.error.code}
                {tx.error.nodeCode === null ? "" : `, ${tx.error.nodeCode}`})
              </div>
            )}
          </div>
        );
      },
    },
  ];
  return (
    <Card
      title="Recent transactions"
      description={`The last 100 the dApps sent, newest first, until Sandtable stops${filter.selected.length === 0 ? "" : `: those of ${filter.selected.map(filter.titleOf).join(" and ")}`}.`}
      flush
    >
      <Table
        caption="Transactions sent through the wallet"
        hideCaption
        columns={columns}
        rows={filter.selected.length === 0 ? status.transactions : transactionsOfApps(status.transactions, filter)}
        rowKey={(tx) => tx.id}
        empty={<EmptyState compact icon="transfer" title="No transactions yet" description="A transaction a dApp sends shows here, with its outcome." />}
      />
    </Card>
  );
}

function AccountsCard({ status, filter }: { status: WalletStatus; filter: AppFilter }) {
  const columns: Column<WalletAccount>[] = [
    { id: "alias", header: "Account", cell: (account) => <span className={styles.mono}>{account.alias}</span> },
    ...(filter.apps.length === 0
      ? []
      : [
          {
            id: "app",
            header: "App",
            width: "10rem",
            cell: (account: WalletAccount) => {
              const app = appOfAccount(account, filter);
              return app === null ? <span className={styles.muted}>none</span> : filter.titleOf(app);
            },
          },
        ]),
    {
      id: "party",
      header: "Party",
      cell: (account) =>
        account.partyId === null ? <span className={styles.muted}>Not allocated yet</span> : <Id value={account.partyId} what="the party id" />,
    },
    { id: "user", header: "Submits as", width: "14rem", cell: (account) => `${account.user} on ${account.unit}` },
  ];
  return (
    <Card title="Accounts" description="Each seed user with a primary party is one account, which dApps see as a party with its alias as the hint." flush>
      {status.accountsProblem === null ? null : (
        <Callout tone="unknown" title="Accounts unknown now">
          {status.accountsProblem}
        </Callout>
      )}
      <Table
        caption="The wallet's accounts"
        hideCaption
        columns={columns}
        rows={accountsByApp(status.accounts, filter)}
        rowKey={(account) => `${account.unit}/${account.user}`}
        empty={
          <EmptyState
            compact
            icon="key"
            title="No accounts"
            description="Add a primaryParty to a user in your spec's seed.users, and that user's party becomes an account here."
          />
        }
      />
    </Card>
  );
}

function HowItWorks() {
  return (
    <Card title="How the wallet works" level={2}>
      <ul className={styles.points}>
        <li>
          It is a remote wallet under CIP-103, the Canton dApp Standard, on its own port on 127.0.0.1. A dApp built on the dApp SDK adds it with the snippet
          above; any other CIP-103 client uses the URL.
        </li>
        <li>
          Connecting, and every transaction, wait here for you. The dApp opens a small window of the wallet's that says so, and it closes once you decide. Only
          you approve: agents cannot.
        </li>
        <li>
          A transaction runs as the account's user on its validator, with a token Sandtable keeps to itself. The dApp never holds a ledger token. Reads through
          the wallet (ledgerApi) are reads only.
        </li>
        <li className={styles.muted}>
          It cannot sign messages, and it holds no external parties: every account is a party hosted on your local validators. Connections end when Sandtable
          stops.
        </li>
      </ul>
    </Card>
  );
}
