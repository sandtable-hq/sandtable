// The Wallet screen under /wallet: Sandtable's CIP-103 wallet for the dApps you test, in tabs for what
// you come to do. The wallet's URL is in the header on every tab.
//
//   /wallet               Waiting for you: connections and transactions to approve or reject
//   /wallet/connect       Connect a dApp: the URL, the SDK snippet, and the steps
//   /wallet/dapps         the connected dApps, their account and auto-approve
//   /wallet/transactions  what the dApps ran
//   /wallet/accounts      the accounts, by app
//
// Every decision here goes through routes for your session only: an agent never approves.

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
  Tabs,
  useToast,
  type Column,
} from "@sandtable/ui";
import { walletRoutes, WALLET_TOPICS } from "../shared/routes.ts";
import type { ConnectedDapp, PendingRequest, WalletAccount, WalletStatus, WalletTransaction } from "../shared/types.ts";
import {
  TABS,
  tabOf,
  type TabPath,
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

export function WalletScreen({ ctx, route }: ScreenProps) {
  const status = ctx.useQuery(KEY, (signal) => ctx.api.call(walletRoutes.status, { signal }));
  const { events, cache } = ctx;
  useEffect(() => events.subscribe(WALLET_TOPICS.status, (data) => cache.set(KEY, data as WalletStatus)), [events, cache]);
  const now = useNow();
  const filter = ctx.useAppFilter();
  const data = status.data;
  const badge = data === undefined ? null : endpointBadge(data.endpoint);
  const tab = tabOf(route.rest);
  const open = (path: TabPath) => ctx.navigate(`${route.base}${path}`);
  const counts: Record<TabPath, number | null> = {
    "": data?.requests.length ?? null,
    "/connect": null,
    "/dapps": data?.dapps.length ?? null,
    "/transactions": data === undefined ? null : (filter.selected.length === 0 ? data.transactions : transactionsOfApps(data.transactions, filter)).length,
    "/accounts": data === undefined ? null : accountsByApp(data.accounts, filter).length,
  };

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Wallet"
        description="An optional CIP-103 wallet for the dApps you test on this network. It acts as the parties your spec seeds and runs only what you approve here."
        badge={badge === null ? undefined : <Badge tone={badge.tone}>{badge.label}</Badge>}
        meta={
          data?.endpoint.url == null ? undefined : (
            <span className={styles.headerUrl}>
              <span className={styles.muted}>URL for your dApp</span>
              <code className={styles.url}>{data.endpoint.url}</code>
              <CopyButton text={data.endpoint.url} what="the wallet's URL" />
            </span>
          )
        }
        tabs={
          <Tabs<TabPath>
            label="Wallet sections"
            current={tab}
            onSelect={open}
            items={TABS.map((item) => ({ id: item.path, label: item.label, href: `${route.base}${item.path}`, count: counts[item.path] }))}
          />
        }
      />
      {status.status === "error" ? (
        <Callout tone="unknown" title="The wallet is unknown" actions={<Button onClick={status.refetch}>Read again</Button>}>
          {messageOf(status.error)}
          {data === undefined ? null : " What follows is what it said last."}
        </Callout>
      ) : null}
      {data !== undefined && tab !== "" && data.requests.length > 0 ? (
        <Callout
          tone="attention"
          title={`${data.requests.length} ${data.requests.length === 1 ? "request waits" : "requests wait"} for you`}
          actions={
            <Button size="sm" variant="primary" onClick={() => open("")}>
              Review
            </Button>
          }
        >
          A dApp waits for your answer. Each request expires after 5 minutes, and then nothing runs.
        </Callout>
      ) : null}
      {data === undefined ? (
        <Card title={TABS.find((item) => item.path === tab)?.label}>
          <div className={styles.loading}>
            <Skeleton height="1.25rem" />
            <Skeleton height="1.25rem" width="60%" />
          </div>
        </Card>
      ) : tab === "" ? (
        <RequestsCard ctx={ctx} status={data} now={now} onConnect={() => open("/connect")} />
      ) : tab === "/connect" ? (
        <ConnectDapp status={data} onWaiting={() => open("")} />
      ) : tab === "/dapps" ? (
        <DappsCard ctx={ctx} status={data} now={now} onConnect={() => open("/connect")} />
      ) : tab === "/transactions" ? (
        <TransactionsCard ctx={ctx} status={data} now={now} filter={filter} />
      ) : (
        <AccountsCard status={data} filter={filter} />
      )}
    </div>
  );
}

// Connecting a dApp, in the order you do it: the URL, the SDK, then the approval here.
function ConnectDapp({ status, onWaiting }: { status: WalletStatus; onWaiting: () => void }) {
  const { endpoint } = status;
  return (
    <>
      <Card title="Connect a dApp" description="Three steps, once per dApp. The URL stays the same when Sandtable restarts.">
        <ol className={styles.steps}>
          <li className={styles.step}>
            <h3 className={styles.stepTitle}>Copy the wallet's URL</h3>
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
                { label: "Accepts", value: "pages on this machine's loopback addresses, such as your dev servers" },
              ]}
            />
          </li>
          <li className={styles.step}>
            <h3 className={styles.stepTitle}>Add it to your dApp as a remote wallet</h3>
            <p className={styles.muted}>With the dApp SDK, as below. Any other CIP-103 client takes the URL.</p>
            {endpoint.url === null ? null : (
              <div className={styles.code}>
                <pre tabIndex={0} aria-label="Adding Sandtable's wallet with the dApp SDK">
                  {sdkSnippet(endpoint.url)}
                </pre>
                <CopyButton text={sdkSnippet(endpoint.url)} what="the dApp SDK snippet" label="Copy" variant="secondary" className={styles.copy} />
              </div>
            )}
          </li>
          <li className={styles.step}>
            <h3 className={styles.stepTitle}>Connect from your dApp, and approve it here</h3>
            <p className={styles.muted}>
              Your dApp asks to connect, and the request waits under{" "}
              <button type="button" className={styles.inlineLink} onClick={onWaiting}>
                Waiting for you
              </button>
              . Choose the account it acts as, and approve. Its transactions then wait there too, unless you let it run them without asking.
            </p>
          </li>
        </ol>
      </Card>
      <HowItWorks />
    </>
  );
}

function RequestsCard({ ctx, status, now, onConnect }: { ctx: WebContext; status: WalletStatus; now: number; onConnect: () => void }) {
  if (status.requests.length === 0)
    return (
      <Card title="Waiting for you">
        {status.dapps.length === 0 ? (
          <EmptyState
            icon="plug"
            title="No dApp is connected yet"
            description="Point a dApp at the wallet. When it asks to connect, the request waits here for you to approve."
            actions={
              <Button variant="primary" onClick={onConnect}>
                Connect a dApp
              </Button>
            }
          />
        ) : (
          <EmptyState
            compact
            icon="check-circle"
            title="Nothing waits"
            description={`${status.dapps.length === 1 ? "A dApp is" : `${status.dapps.length} dApps are`} connected. When one asks to connect again or sends a transaction, it waits here until you approve or reject it.`}
          />
        )}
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

function DappsCard({ ctx, status, now, onConnect }: { ctx: WebContext; status: WalletStatus; now: number; onConnect: () => void }) {
  if (status.dapps.length === 0)
    return (
      <Card title="Connected dApps">
        <EmptyState
          compact
          icon="plug"
          title="No dApp is connected"
          description="A dApp shows here once you approve its connection, until it disconnects or Sandtable stops."
          actions={
            <Button size="sm" onClick={onConnect}>
              Connect a dApp
            </Button>
          }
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
      description={`The last 100 the dApps sent, newest first, until Sandtable stops${filter.selected.length === 0 ? "" : `, showing those of ${filter.selected.map(filter.titleOf).join(" and ")}`}.`}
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
          above, and any other CIP-103 client uses the URL.
        </li>
        <li>
          Connection requests and transactions wait here for you. The dApp opens a small wallet window that says so, which closes once you decide. Only you can
          approve them. Agents cannot.
        </li>
        <li>
          A transaction runs as the account's user on its validator, with a token Sandtable keeps to itself. The dApp never holds a ledger token. Calls through
          the wallet's ledgerApi can only read.
        </li>
        <li className={styles.muted}>
          It cannot sign messages. Every account is a party hosted on your local validators, so it holds no external parties. Connections end when Sandtable
          stops.
        </li>
      </ul>
    </Card>
  );
}
