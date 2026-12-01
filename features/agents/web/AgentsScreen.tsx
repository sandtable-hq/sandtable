// The agents screen under /agents: the coding agents that may use Sandtable through MCP, a
// dialog that gives a new agent its token and the setup its client needs, and revoking.

import { useEffect, useId, useState, type FormEvent } from "react";
import type { AgentAccess, ScreenProps, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  Card,
  CopyButton,
  Dialog,
  EmptyState,
  PageHeader,
  RadioGroup,
  SegmentedControl,
  Skeleton,
  Table,
  TextField,
  useToast,
  VisuallyHidden,
  type Column,
} from "@sandtable/ui";
import { agentRoutes } from "../shared/routes.ts";
import type { AddedAgent, AgentInfo, AgentList } from "../shared/types.ts";
import { ACCESS_TEXT, ago, nameProblem, revokeConsequences } from "./view.ts";
import styles from "./Agents.module.css";

const LIST_KEY = "agents/list";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function AgentsScreen({ ctx }: ScreenProps) {
  const list = ctx.useQuery(LIST_KEY, (signal) => ctx.api.call(agentRoutes.list, { signal }));
  const [connecting, setConnecting] = useState(false);
  const [revoking, setRevoking] = useState<AgentInfo | null>(null);
  const agents = list.data?.agents ?? [];

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Agents"
        description="Coding agents use Sandtable through MCP, each with its own token. Revoke a token to disconnect its agent."
        actions={
          <Button variant="primary" icon="plus" onClick={() => setConnecting(true)} disabled={list.data?.problem != null}>
            Connect an agent
          </Button>
        }
      />
      {list.data?.problem != null ? (
        <Callout tone="danger" title="No agent is let in">
          {list.data.problem}
        </Callout>
      ) : null}
      {list.data !== undefined && list.data.launch === null ? (
        <Callout tone="warn" title="The MCP server is not installed next to this daemon">
          Agents can be added, and their tokens work, but the setup cannot say how to start the server. It lives in apps/mcp of Sandtable.
        </Callout>
      ) : null}
      {list.status === "error" && list.data === undefined ? (
        <Callout tone="unknown" title="Agents unknown" actions={<Button onClick={list.refetch}>Read again</Button>}>
          {messageOf(list.error)}
        </Callout>
      ) : (
        <AgentsCard list={list.data} onConnect={() => setConnecting(true)} onRevoke={setRevoking} />
      )}
      <HowItWorks />
      <ConnectDialog ctx={ctx} open={connecting} taken={agents.map((agent) => agent.name)} onClose={() => setConnecting(false)} />
      <RevokeDialog ctx={ctx} agent={revoking} onClose={() => setRevoking(null)} />
    </div>
  );
}

function AgentsCard({ list, onConnect, onRevoke }: { list: AgentList | undefined; onConnect: () => void; onRevoke: (agent: AgentInfo) => void }) {
  const now = Date.now();
  const columns: Column<AgentInfo>[] = [
    { id: "name", header: "Agent", cell: (agent) => <span className={styles.name}>{agent.name}</span> },
    {
      id: "access",
      header: "Access",
      width: "12rem",
      cell: (agent) => (
        <Badge tone={agent.access === "operate" ? "attention" : "neutral"} size="sm" title={ACCESS_TEXT[agent.access].hint}>
          {ACCESS_TEXT[agent.access].label}
        </Badge>
      ),
    },
    { id: "token", header: "Token", width: "8rem", dropWhenNarrow: true, cell: (agent) => <span className={styles.mono}>…{agent.tokenHint}</span> },
    { id: "added", header: "Added", width: "9rem", dropWhenNarrow: true, cell: (agent) => <time dateTime={agent.createdAt}>{ago(agent.createdAt, now)}</time> },
    {
      id: "used",
      header: "Last let in",
      width: "11rem",
      dropWhenNarrow: true,
      cell: (agent) =>
        agent.lastUsedAt === null ? (
          <span className={styles.muted} title="Since the daemon started">
            Not yet
          </span>
        ) : (
          <time dateTime={agent.lastUsedAt}>{ago(agent.lastUsedAt, now)}</time>
        ),
    },
    {
      id: "actions",
      header: <span className={styles.hidden}>Actions</span>,
      width: "7rem",
      cell: (agent) => (
        <Button size="sm" variant="ghost" icon="x" onClick={() => onRevoke(agent)}>
          Revoke<VisuallyHidden> {agent.name}</VisuallyHidden>
        </Button>
      ),
    },
  ];
  if (list === undefined) {
    return (
      <Card title="Connected agents">
        <div className={styles.loading}>
          <Skeleton height="1.25rem" />
          <Skeleton height="1.25rem" width="70%" />
        </div>
      </Card>
    );
  }
  return (
    <Card title="Connected agents" flush>
      <Table
        caption="Agents that may use Sandtable"
        hideCaption
        columns={columns}
        rows={list.agents}
        rowKey={(agent) => agent.name}
        empty={
          <EmptyState
            icon="key"
            title="No agents yet"
            description="Connect a coding agent, such as Claude Code or Cursor, to let it read this network, and change it if you allow."
            actions={
              list.problem === null ? (
                <Button size="sm" icon="plus" onClick={onConnect}>
                  Connect an agent
                </Button>
              ) : undefined
            }
          />
        }
      />
    </Card>
  );
}

function HowItWorks() {
  return (
    <Card title="How agent access works" level={2}>
      <ul className={styles.points}>
        <li>Each agent gets its own token, shown once. Sandtable keeps only a hash of it, in this network's state folder, which is never committed.</li>
        <li>
          <strong>Read</strong> lets the agent read status, plans, logs, the ledger, topology, and permissions. <strong>Read and operate</strong> also lets it
          change the network, deploy, and submit commands. Before it approves a plan step, it is told what the step interrupts or loses, and asked to check with
          you.
        </li>
        <li>Agents never see your session token, and never add or revoke agents. Revoking a token disconnects its agent at once.</li>
        <li className={styles.muted}>
          Tokens keep a well-behaved agent to what you allowed. Any program running as you can read Sandtable's files, so they are no wall against your own
          programs.
        </li>
      </ul>
    </Card>
  );
}

type ClientChoice = "claude-code" | "json";

function ConnectDialog({ ctx, open, taken, onClose }: { ctx: WebContext; open: boolean; taken: readonly string[]; onClose: () => void }) {
  const toast = useToast();
  const formId = useId();
  const nameId = useId();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<AgentAccess>("read");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<AddedAgent | null>(null);
  const [client, setClient] = useState<ClientChoice>("claude-code");
  const problem = nameProblem(name.trim(), taken);

  // The name field takes the focus once the dialog is open. This runs after the dialog's own effect,
  // which opens it and focuses its first control.
  useEffect(() => {
    if (open && added === null) document.getElementById(nameId)?.focus();
  }, [open, added, nameId]);

  function close(): void {
    if (busy) return;
    setName("");
    setAccess("read");
    setTouched(false);
    setAdded(null);
    setClient("claude-code");
    onClose();
  }

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    if (problem !== null) return;
    setBusy(true);
    try {
      const answer = await ctx.api.call(agentRoutes.add, { body: { name: name.trim(), access } });
      ctx.cache.invalidate("agents/");
      setAdded(answer);
    } catch (error) {
      toast.show({ title: "Agent not added", body: messageOf(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  if (added !== null) {
    const setup = added.setup;
    const text = setup === null ? null : client === "claude-code" ? setup.claudeCode : setup.json;
    return (
      <Dialog
        open={open}
        onClose={close}
        size="lg"
        title={`Connect ${added.agent.name}`}
        description={`${ACCESS_TEXT[added.agent.access].label} access. Copy the setup now: the token is not shown again.`}
        footer={
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        }
      >
        <div className={styles.setup}>
          {setup === null || text === null ? (
            <Callout tone="warn" title="No setup to copy">
              The MCP server is not installed next to this daemon. The token works with it once it is.
            </Callout>
          ) : (
            <>
              <SegmentedControl<ClientChoice>
                label="MCP client"
                value={client}
                onChange={setClient}
                options={[
                  { value: "claude-code", label: "Claude Code" },
                  { value: "json", label: "Other MCP clients" },
                ]}
              />
              <p className={styles.lead}>
                {client === "claude-code"
                  ? "Run this in a terminal, in the folder you use Claude Code from. Claude Code keeps it in your own settings, not in the repository."
                  : "Add this to your client's MCP settings, such as ~/.cursor/mcp.json for Cursor or claude_desktop_config.json for Claude Desktop. Keep it out of files you commit."}
              </p>
              <div className={styles.code}>
                <pre tabIndex={0}>
                  <code>{text}</code>
                </pre>
                <CopyButton
                  text={text}
                  what={client === "claude-code" ? "the command" : "the settings"}
                  label="Copy"
                  variant="secondary"
                  className={styles.copy}
                />
              </div>
            </>
          )}
          <div className={styles.token}>
            <span className={styles.tokenLabel}>Token alone</span>
            <code className={styles.tokenValue}>{added.token}</code>
            <CopyButton text={added.token} what="the token" />
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Connect an agent"
      description="The agent gets its own token, and the setup its MCP client needs."
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" icon="key" busy={busy}>
            Create token
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={(event) => void create(event)}>
        <TextField
          id={nameId}
          label="Name"
          hint="Lowercase letters, digits, and hyphens"
          placeholder="claude-code"
          value={name}
          onChange={(event) => setName(event.target.value)}
          error={touched ? (problem ?? undefined) : undefined}
        />
        <RadioGroup<AgentAccess>
          label="Access"
          value={access}
          onChange={setAccess}
          options={(["read", "operate"] as const).map((value) => ({ value, label: ACCESS_TEXT[value].label, hint: ACCESS_TEXT[value].hint }))}
        />
      </form>
    </Dialog>
  );
}

function RevokeDialog({ ctx, agent, onClose }: { ctx: WebContext; agent: AgentInfo | null; onClose: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function revoke(): Promise<void> {
    if (agent === null) return;
    setBusy(true);
    try {
      await ctx.api.call(agentRoutes.revoke, { params: { name: agent.name } });
      ctx.cache.invalidate("agents/");
      toast.show({ title: `Revoked ${agent.name}`, tone: "ok" });
      onClose();
    } catch (error) {
      toast.show({ title: `${agent.name} not revoked`, body: messageOf(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  // The kit's ConfirmDialog speaks of nodes and data, which revoking does not touch: this says what
  // it does take away.
  return (
    <Dialog
      open={agent !== null}
      onClose={busy ? () => {} : onClose}
      tone="warn"
      title={`Revoke ${agent?.name ?? "the agent"}?`}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" icon="x" busy={busy} onClick={() => void revoke()}>
            Revoke
          </Button>
        </>
      }
    >
      <ul className={styles.points}>
        {(agent === null ? [] : revokeConsequences(agent.name)).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </Dialog>
  );
}
