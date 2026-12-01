// The Connect screen under /connect: per validator, what an application needs to reach it, its
// endpoints, parties by alias, users, a token for a user, and snippets that use them. And the
// whole network's .env and env.json. Everything comes from the core's GET /api/env, which the shell
// keeps current from the `env` topic, and POST /api/tokens.

import { useId, useState } from "react";
import { CORE_QUERY_KEYS, coreRoutes, hostsLedgerApi, type Env, type EnvUnit, type LedgerToken, type ScreenProps, type WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  CopyButton,
  EmptyState,
  FieldRow,
  Id,
  KeyValue,
  PageHeader,
  SegmentedControl,
  SelectField,
  Skeleton,
  TextField,
  useToast,
  VisuallyHidden,
} from "@sandtable/ui";
import {
  OTHER_USER,
  SNIPPET_KINDS,
  SNIPPET_LABELS,
  chosenUser,
  defaultChoice,
  downloads,
  endpointLabel,
  kindLabel,
  orderedUnits,
  parseEnv,
  partyRows,
  snippet,
  tokenChoices,
  userProblem,
  type Download,
  type SnippetKind,
} from "./view.ts";
import styles from "./Connect.module.css";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function save(file: Download): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: file.type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const KEEP_OUT = "It holds admin tokens: keep it out of git.";

export function ConnectScreen({ ctx }: ScreenProps) {
  const env = ctx.useQuery(CORE_QUERY_KEYS.env, async (signal) => parseEnv(await ctx.api.call(coreRoutes.env, { signal })));
  const data = env.data;
  const files = data === undefined ? null : downloads(data);
  const units = data === undefined ? [] : orderedUnits(data);

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Connect"
        description="What your application needs to reach this network: endpoints, party ids, users, and tokens. Every address is on 127.0.0.1."
        meta={
          data === undefined ? undefined : (
            <KeyValue
              layout="inline"
              items={[
                { label: "Network", value: data.network, mono: true },
                { label: "Contract", value: `version ${data.version}` },
                { label: "Audience", value: data.audience, mono: true },
              ]}
            />
          )
        }
        actions={
          <>
            <Button
              disabled={files === null || !("text" in files.dotenv)}
              title={files !== null && "problem" in files.dotenv ? files.dotenv.problem : `Every unit's values as SANDTABLE_* variables. ${KEEP_OUT}`}
              onClick={() => {
                if (files !== null && "text" in files.dotenv) save(files.dotenv);
              }}
            >
              Download .env
            </Button>
            <Button disabled={files === null} title={`The connection contract as JSON. ${KEEP_OUT}`} onClick={() => files !== null && save(files.json)}>
              Download env.json
            </Button>
          </>
        }
      />
      {env.status === "error" && data !== undefined ? (
        <Callout
          tone="warn"
          title="Showing what was read last"
          actions={
            <Button size="sm" icon="refresh" onClick={env.refetch}>
              Try again
            </Button>
          }
        >
          {messageOf(env.error)}
        </Callout>
      ) : null}
      {files !== null && "problem" in files.dotenv ? (
        <Callout tone="warn" title="No .env file for this network">
          {files.dotenv.problem}
        </Callout>
      ) : null}
      {data === undefined ? (
        env.status === "error" ? (
          <Callout
            tone="unknown"
            title="Endpoints unknown"
            actions={
              <Button size="sm" icon="refresh" onClick={env.refetch}>
                Try again
              </Button>
            }
          >
            {messageOf(env.error)}
          </Callout>
        ) : (
          <Card title="Validators">
            <div className={styles.loading} role="status" aria-busy="true">
              <VisuallyHidden>Reading the network's endpoints…</VisuallyHidden>
              <Skeleton height="1.25rem" width="40%" />
              <Skeleton height="1.25rem" />
              <Skeleton height="1.25rem" width="70%" />
            </div>
          </Card>
        )
      ) : units.length === 0 ? (
        <Card>
          <EmptyState
            icon="plug"
            title="Nothing to connect to yet"
            description="The network has not been created. Bring it up from the Network screen or with npx sandtable up: each unit appears here once it exists."
            actions={
              <ButtonLink href="/network" size="sm" onNavigate={(to) => ctx.navigate(to)}>
                Open the Network screen
              </ButtonLink>
            }
          />
        </Card>
      ) : (
        units.map((unit) => <UnitCard key={unit.id} ctx={ctx} env={data} unit={unit} />)
      )}
      <FromYourProject />
    </div>
  );
}

function UnitCard({ ctx, env, unit }: { ctx: WebContext; env: Env; unit: EnvUnit }) {
  const parties = partyRows(unit);
  return (
    <Card title={<span className={styles.unitTitle}>{unit.id}</span>} description={kindLabel(unit.kind)}>
      <div className={styles.unitBody}>
        <div className={styles.column}>
          <section className={styles.section} aria-label={`Endpoints of ${unit.id}`}>
            <h3 className={styles.heading}>Endpoints</h3>
            {unit.endpoints.length === 0 ? (
              <p className={styles.muted}>None yet: a unit publishes its endpoints once it is created.</p>
            ) : (
              <ul className={styles.rows}>
                {unit.endpoints.map((endpoint) => (
                  <li key={endpoint.name} className={styles.row}>
                    <span className={styles.rowName}>
                      <span>{endpointLabel(endpoint.name)}</span>
                      <span className={styles.small}>{endpoint.protocol === "grpc" ? "gRPC" : "HTTP"}</span>
                      {endpoint.auth === "none" ? (
                        <Badge tone="warn" size="sm" glyph="triangle" title="Anyone on this machine can call it. It listens on 127.0.0.1 only.">
                          no auth
                        </Badge>
                      ) : null}
                    </span>
                    <code className={styles.value}>{endpoint.address}</code>
                    <CopyButton text={endpoint.address} what={`the ${endpointLabel(endpoint.name)} address of ${unit.id}`} className={styles.rowCopy} />
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={styles.section} aria-label={`Parties on ${unit.id}`}>
            <h3 className={styles.heading}>Parties</h3>
            {parties.length === 0 ? (
              <p className={styles.muted}>None by alias: the spec's seed hosts no party here.</p>
            ) : (
              <ul className={styles.rows}>
                {parties.map((party) => (
                  <li key={party.alias} className={styles.pair}>
                    <span className={styles.alias}>{party.alias}</span>
                    <Id value={party.id} head={14} tail={8} what={`the party id of ${party.alias}`} />
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={styles.section} aria-label={`Users on ${unit.id}`}>
            <h3 className={styles.heading}>Users</h3>
            {unit.users.length === 0 ? (
              <p className={styles.muted}>None from the spec's seed. A token can still be minted for any user id.</p>
            ) : (
              <ul className={styles.users}>
                {unit.users.map((user) => (
                  <li key={user} className={styles.user}>
                    {user}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        {hostsLedgerApi(unit) ? <UseIt ctx={ctx} env={env} unit={unit} /> : null}
      </div>
    </Card>
  );
}

// The token picker and the snippets that use what it minted.
function UseIt({ ctx, env, unit }: { ctx: WebContext; env: Env; unit: EnvUnit }) {
  const toast = useToast();
  const typedId = useId();
  const [choice, setChoice] = useState(() => defaultChoice(unit));
  const [typed, setTyped] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [minted, setMinted] = useState<LedgerToken | null>(null);
  const [kind, setKind] = useState<SnippetKind>("curl");
  const user = chosenUser(choice, typed);
  const problem = choice === OTHER_USER ? userProblem(typed.trim()) : null;
  const token = minted !== null && minted.user === user ? minted : null;
  const code = user === null ? null : snippet(kind, { unit, audience: env.audience, user, token: token?.token ?? null });

  async function mint(): Promise<void> {
    setTouched(true);
    if (user === null) return;
    setBusy(true);
    try {
      setMinted(await ctx.api.call(coreRoutes.token, { body: { unit: unit.id, user } }));
    } catch (error) {
      toast.show({ title: `No token for ${user}`, body: messageOf(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.column}>
      <section className={styles.section} aria-label={`A token on ${unit.id}`}>
        <h3 className={styles.heading}>Token</h3>
        <FieldRow>
          <SelectField
            label="Token for"
            className={styles.picker}
            value={choice}
            onChange={(event) => {
              setChoice(event.target.value);
              setTouched(false);
              if (event.target.value === OTHER_USER) setTimeout(() => document.getElementById(typedId)?.focus(), 0);
            }}
            options={tokenChoices(unit)}
          />
          {choice === OTHER_USER ? (
            <TextField
              id={typedId}
              label="User id"
              mono
              className={styles.typed}
              placeholder="carol-app"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void mint();
              }}
              error={touched ? (problem ?? undefined) : undefined}
            />
          ) : null}
          <Button icon="key" busy={busy} onClick={() => void mint()}>
            Mint token
          </Button>
        </FieldRow>
        {token !== null ? (
          <div className={styles.minted}>
            <div className={styles.well}>
              <code aria-label={`Token for ${token.user} on ${token.unit}`}>{token.token}</code>
              <CopyButton text={token.token} what={`the token for ${token.user}`} />
            </div>
            <p className={styles.small}>
              For <strong>{token.user}</strong> on {token.unit}. It carries that user's rights; the node refuses it if the user does not exist there.
            </p>
          </div>
        ) : null}
      </section>
      <section className={styles.section} aria-label={`Snippets for ${unit.id}`}>
        <div className={styles.snippetHead}>
          <h3 className={styles.heading}>Try it</h3>
          <SegmentedControl<SnippetKind>
            label={`Snippet for ${unit.id}`}
            size="sm"
            value={kind}
            onChange={setKind}
            options={SNIPPET_KINDS.map((value) => ({ value, label: SNIPPET_LABELS[value] }))}
          />
        </div>
        {code === null ? (
          <p className={styles.muted}>Type a user id above to see the snippets for it.</p>
        ) : (
          <div className={styles.code}>
            <pre tabIndex={0} aria-label={`${SNIPPET_LABELS[kind]} for ${unit.id}`}>
              <code>{code}</code>
            </pre>
            <CopyButton text={code} what={`the ${SNIPPET_LABELS[kind]} snippet`} label="Copy" variant="secondary" className={styles.copy} />
          </div>
        )}
      </section>
    </div>
  );
}

function FromYourProject() {
  const commands = [
    "# Every value as SANDTABLE_* variables, readable by you only",
    "npx sandtable env --format dotenv --out .env",
    "",
    "# Your own config file, with {{ placeholders }} filled in",
    "npx sandtable env --template app.env.tmpl --out app.env",
    "",
    "# A token for one user, for a script",
    "TOKEN=$(npx sandtable token alice-app --on bank-a)",
  ].join("\n");
  return (
    <Card title="From your project" description="The same values from the command line, in the folder with sandtable.json." level={2}>
      <div className={styles.about}>
        <div className={styles.code}>
          <pre tabIndex={0} aria-label="Commands">
            <code>{commands}</code>
          </pre>
          <CopyButton text={commands} what="the commands" label="Copy" variant="secondary" className={styles.copy} />
        </div>
        <ul className={styles.points}>
          <li>
            The daemon also keeps <code>.sandtable/&lt;network&gt;/env.json</code> current, readable by you only, so a tool can read it without asking.
          </li>
          <li>
            Tokens are HS256 JWTs signed with upstream's public secret <code>unsafe</code>. They tell users apart and keep nobody out: never point this network
            at anything of real value.
          </li>
          <li>A browser UI should not hold a token. Let your dev server add it as it forwards the UI's ledger calls.</li>
        </ul>
      </div>
    </Card>
  );
}
