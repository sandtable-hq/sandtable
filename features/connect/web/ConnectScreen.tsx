// The Connect screen under /connect: what an application needs to reach the network, one validator
// at a time. A list of the validators, grouped by the app each runs, beside the one in view: its
// Ledger API addresses, its parties and users, where each value is in your project (its SANDTABLE_*
// variable and its template placeholder), a token for a user, and snippets that use it. An app's
// entry shows what its app spec declares. The selection is in the address, so a link opens it:
//
//   /connect/units/<id>    a validator
//   /connect/apps/<id>     an app
//
// Everything comes from the core's GET /api/env, which the shell keeps current from the `env`
// topic, and POST /api/tokens.

import { useId, useState, type ReactNode } from "react";
import {
  CORE_QUERY_KEYS,
  coreRoutes,
  envVariableName,
  hostsLedgerApi,
  type Env,
  type EnvUnit,
  type LedgerToken,
  type PublicEnvApp,
  type ScreenProps,
  type WebContext,
} from "@sandtable/model";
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
  appOfUnit,
  appPartyRows,
  chosenUser,
  defaultChoice,
  downloads,
  endpointLabel,
  endpointValues,
  kindLabel,
  parseEnv,
  parseSelection,
  partyValues,
  projectCommands,
  resolveSelection,
  selectionPath,
  snippet,
  tokenChoices,
  unitGroups,
  userProblem,
  type ConfigValue,
  type ConnectSelection,
  type Download,
  type SnippetKind,
  type UnitGroup,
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

const KEEP_OUT = "It holds admin tokens, so keep it out of git.";

export function ConnectScreen({ ctx, route }: ScreenProps) {
  const env = ctx.useQuery(CORE_QUERY_KEYS.env, async (signal) => parseEnv(await ctx.api.call(coreRoutes.env, { signal })));
  const filter = ctx.useAppFilter();
  const data = env.data;
  const selected = filter.selected;
  const files = data === undefined ? null : downloads(data, selected);
  const groups = data === undefined ? [] : unitGroups(data, selected);
  const units = groups.flatMap((group) => group.units);
  const apps = selected.map(filter.titleOf).join(" and ");
  const { shown, missing } = resolveSelection(parseSelection(route.rest), groups);
  const go = (selection: ConnectSelection) => ctx.navigate(`${route.base}${selectionPath(selection)}`);
  const shownUnit = shown?.kind === "unit" ? (units.find((unit) => unit.id === shown.id) ?? null) : null;
  const shownApp =
    data === undefined || shown === null ? null : shown.kind === "app" ? (data.apps.find((app) => app.id === shown.id) ?? null) : appOfUnit(data, shown.id);

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Connect"
        description="Pick the validator your application talks to for the addresses, party ids, users, and token it needs. Every address is on 127.0.0.1."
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
              title={
                files !== null && "problem" in files.dotenv
                  ? files.dotenv.problem
                  : `${selected.length === 0 ? "Every unit's values" : `The values for ${apps}`} as SANDTABLE_* variables. ${KEEP_OUT}`
              }
              onClick={() => {
                if (files !== null && "text" in files.dotenv) save(files.dotenv);
              }}
            >
              Download .env
            </Button>
            <Button
              disabled={files === null}
              title={`${selected.length === 0 ? "The connection contract" : `The part of the connection contract for ${apps},`} as JSON. ${KEEP_OUT}`}
              onClick={() => files !== null && save(files.json)}
            >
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
      ) : groups.every((group) => group.units.length === 0 && group.kind !== "app") ? (
        <Card>
          <EmptyState
            icon="plug"
            title="Nothing to connect to yet"
            description="The network has not been created. Bring it up from the Network screen or with sandtable up, and each unit appears here once it exists."
            actions={
              <ButtonLink href="/network" size="sm" onNavigate={(to) => ctx.navigate(to)}>
                Open the Network screen
              </ButtonLink>
            }
          />
        </Card>
      ) : (
        <div className={styles.layout}>
          <Navigator groups={groups} grouped={data.apps.length > 0} shown={shown} onSelect={go} />
          <div className={styles.detail}>
            {missing !== null && (shown === null || shown.id !== missing.id || shown.kind !== missing.kind) ? (
              <Callout tone="neutral" title={`No ${missing.kind === "unit" ? "unit" : "app"} ${missing.id} here`} role="status">
                {selected.length > 0 ? "The app filter leaves it out, or the network does not have it." : "The network does not have it."} Showing{" "}
                {shown === null ? "nothing" : shown.id} instead.
              </Callout>
            ) : null}
            {shownUnit !== null ? (
              <UnitDetail key={shownUnit.id} ctx={ctx} env={data} unit={shownUnit} app={shownApp} onSelectApp={(id) => go({ kind: "app", id })} />
            ) : shownApp !== null ? (
              <AppDetail app={shownApp} env={data} onSelectUnit={(id) => go({ kind: "unit", id })} />
            ) : null}
            <FromYourProject app={shownApp?.id ?? (selected.length === 1 ? (selected[0] ?? null) : null)} unit={shownUnit} />
          </div>
        </div>
      )}
    </div>
  );
}

// The list on the left: each app with its validators, then the validators of no app, then the SV.
// A network of no app is one list.
function Navigator({
  groups,
  grouped,
  shown,
  onSelect,
}: {
  groups: readonly UnitGroup[];
  grouped: boolean;
  shown: ConnectSelection | null;
  onSelect: (selection: ConnectSelection) => void;
}) {
  const is = (selection: ConnectSelection): boolean => shown !== null && shown.kind === selection.kind && shown.id === selection.id;
  const value = shown === null ? "" : `${shown.kind}:${shown.id}`;
  return (
    <>
      {/* On a narrow screen, one control instead of the list, so what is in view comes first. */}
      <label className={styles.navSelect}>
        <span className={styles.navTitle}>Show</span>
        <select
          value={value}
          onChange={(event) => {
            const [kind, ...rest] = event.target.value.split(":");
            onSelect({ kind: kind === "app" ? "app" : "unit", id: rest.join(":") });
          }}
        >
          {groups.map((group) => {
            const title =
              group.kind === "app" ? group.app.title : group.kind === "no-app" ? (grouped ? "Validators of no app" : "Validators") : "Super validator";
            return (
              <optgroup key={group.kind === "app" ? `app-${group.app.id}` : group.kind} label={title}>
                {group.kind === "app" ? <option value={`app:${group.app.id}`}>{`All of ${group.app.title}`}</option> : null}
                {group.units.map((unit) => (
                  <option key={unit.id} value={`unit:${unit.id}`}>
                    {unit.id}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
      </label>
      <nav className={styles.navigator} aria-label="Validators">
        {groups.map((group) => {
          const title =
            group.kind === "app" ? group.app.title : group.kind === "no-app" ? (grouped ? "Validators of no app" : "Validators") : "Super validator";
          return (
            <section key={group.kind === "app" ? `app-${group.app.id}` : group.kind} className={styles.navGroup}>
              {grouped || group.kind !== "no-app" ? <h2 className={styles.navTitle}>{title}</h2> : null}
              <ul className={styles.navList}>
                {group.kind === "app" ? (
                  <li>
                    <button
                      type="button"
                      className={styles.navItem}
                      aria-current={is({ kind: "app", id: group.app.id }) ? "true" : undefined}
                      onClick={() => onSelect({ kind: "app", id: group.app.id })}
                    >
                      <span className={styles.navName}>The app</span>
                      <span className={styles.navNote}>its parties and users</span>
                    </button>
                  </li>
                ) : null}
                {group.units.map((unit) => (
                  <li key={unit.id}>
                    <button
                      type="button"
                      className={styles.navItem}
                      aria-current={is({ kind: "unit", id: unit.id }) ? "true" : undefined}
                      onClick={() => onSelect({ kind: "unit", id: unit.id })}
                    >
                      <span className={`${styles.navName} ${styles.mono}`}>{unit.id}</span>
                      <span className={styles.navNote}>
                        {kindLabel(unit.kind)}
                        {Object.keys(unit.parties).length > 0
                          ? ` · ${Object.keys(unit.parties).length} part${Object.keys(unit.parties).length === 1 ? "y" : "ies"}`
                          : ""}
                      </span>
                    </button>
                  </li>
                ))}
                {group.kind === "app" && group.units.length === 0 ? <li className={styles.navNote}>No validator created yet</li> : null}
              </ul>
            </section>
          );
        })}
      </nav>
    </>
  );
}

// One value and where it is in your project: its SANDTABLE_* variable and its template placeholder.
function ValueRow({ label, value, what, extra }: { label: ReactNode; value: ConfigValue; what: string; extra?: ReactNode }) {
  return (
    <li className={styles.valueRow}>
      <span className={styles.rowName}>
        {label}
        {extra}
      </span>
      <span className={styles.valueLine}>
        <code className={styles.value}>{value.value}</code>
        <CopyButton text={value.value} what={what} />
      </span>
      <span className={styles.configLine}>
        <code title="The variable sandtable env --format dotenv writes it as">{value.variable}</code>
        <code title="The placeholder a template asks for it with">{value.placeholder}</code>
      </span>
    </li>
  );
}

function EndpointRow({ unit, value }: { unit: EnvUnit; value: ReturnType<typeof endpointValues>["ledger"][number] }) {
  const { endpoint } = value;
  return (
    <ValueRow
      label={<span>{endpointLabel(endpoint.name)}</span>}
      extra={
        <>
          <span className={styles.small}>{endpoint.protocol === "grpc" ? "gRPC" : "HTTP"}</span>
          {endpoint.auth === "none" ? (
            <Badge tone="warn" size="sm" glyph="triangle" title="Anyone on this machine can call it. It listens on 127.0.0.1 only.">
              no auth
            </Badge>
          ) : null}
        </>
      }
      value={value}
      what={`the ${endpointLabel(endpoint.name)} address of ${unit.id}`}
    />
  );
}

// A validator: the Ledger API first, then its parties and users, its other endpoints folded away, and
// a token for a user with snippets that use it.
function UnitDetail({
  ctx,
  env,
  unit,
  app,
  onSelectApp,
}: {
  ctx: WebContext;
  env: Env;
  unit: EnvUnit;
  app: PublicEnvApp | null;
  onSelectApp: (id: string) => void;
}) {
  const { ledger, other } = endpointValues(unit);
  const parties = partyValues(unit);
  const main = ledger.length > 0 ? ledger : other;
  const rest = ledger.length > 0 ? other : [];
  return (
    <>
      <Card
        title={<span className={styles.unitTitle}>{unit.id}</span>}
        description={
          app === null ? (
            kindLabel(unit.kind)
          ) : (
            <>
              {kindLabel(unit.kind)} of{" "}
              <button type="button" className={styles.inlineLink} onClick={() => onSelectApp(app.id)}>
                {app.title}
              </button>
            </>
          )
        }
      >
        <div className={styles.column}>
          <section className={styles.section} aria-label={`${ledger.length > 0 ? "Ledger API" : "Endpoints"} of ${unit.id}`}>
            <h3 className={styles.heading}>{ledger.length > 0 ? "Ledger API" : "Endpoints"}</h3>
            {main.length === 0 ? (
              <p className={styles.muted}>None yet. A unit publishes its endpoints once it is created.</p>
            ) : (
              <ul className={styles.rows}>
                {main.map((value) => (
                  <EndpointRow key={value.name} unit={unit} value={value} />
                ))}
              </ul>
            )}
          </section>
          <section className={styles.section} aria-label={`Parties on ${unit.id}`}>
            <h3 className={styles.heading}>Parties</h3>
            {parties.length === 0 ? (
              <p className={styles.muted}>None by alias, because the spec's seed hosts no party here.</p>
            ) : (
              <ul className={styles.rows}>
                {parties.map((party) => (
                  <ValueRow key={party.name} label={<span className={styles.alias}>{party.name}</span>} value={party} what={`the party id of ${party.name}`} />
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
          {rest.length > 0 ? (
            <details className={styles.more}>
              <summary>Other endpoints ({rest.length})</summary>
              <ul className={styles.rows}>
                {rest.map((value) => (
                  <EndpointRow key={value.name} unit={unit} value={value} />
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </Card>
      {hostsLedgerApi(unit) ? (
        <Card title="Use it" description={`A token for a user on ${unit.id}, and calls that use it.`}>
          <UseIt ctx={ctx} env={env} unit={unit} />
        </Card>
      ) : null}
    </>
  );
}

// An app: what its app spec declares, under the app's id, as the `apps` section and the
// SANDTABLE_APP_ variables carry it, and its validators.
function AppDetail({ app, env, onSelectUnit }: { app: PublicEnvApp; env: Env; onSelectUnit: (id: string) => void }) {
  const parties = appPartyRows(app);
  return (
    <Card
      title={app.title}
      description={
        <>
          What the app spec of <code className={styles.unitTitle}>{app.id}</code> declares. It is in <code>env.json</code>'s <code>apps</code>, the{" "}
          <code>{envVariableName("APP", app.id)}_</code> variables, and templates.
        </>
      }
    >
      <div className={styles.column}>
        <section className={styles.section} aria-label={`Validators of ${app.title}`}>
          <h3 className={styles.heading}>Validators</h3>
          {app.validators.length === 0 ? (
            <p className={styles.muted}>None created yet.</p>
          ) : (
            <ul className={styles.users}>
              {app.validators.map((id) => (
                <li key={id}>
                  <button type="button" className={styles.unitButton} onClick={() => onSelectUnit(id)}>
                    {id}
                    <span className={styles.small}> · {env.units.find((unit) => unit.id === id)?.endpoints.length ?? 0} endpoints</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={styles.section} aria-label={`Parties of ${app.title}`}>
          <h3 className={styles.heading}>Parties</h3>
          {parties.length === 0 ? (
            <p className={styles.muted}>None allocated by alias. Either the app spec declares none, or they are not allocated yet.</p>
          ) : (
            <ul className={styles.rows}>
              {parties.map((party) => (
                <ValueRow
                  key={party.alias}
                  label={<span className={styles.alias}>{party.alias}</span>}
                  value={{ name: party.alias, value: party.id, variable: party.variable, placeholder: `{{ apps.${app.id}.parties.${party.alias} }}` }}
                  what={`the party id of ${party.alias}`}
                />
              ))}
            </ul>
          )}
        </section>
        <section className={styles.section} aria-label={`Users of ${app.title}`}>
          <h3 className={styles.heading}>Users</h3>
          {app.users.length === 0 ? (
            <p className={styles.muted}>None from the app spec.</p>
          ) : (
            <ul className={styles.users}>
              {app.users.map((user) => (
                <li key={user} className={styles.user}>
                  {user}
                </li>
              ))}
            </ul>
          )}
        </section>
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
              For <strong>{token.user}</strong> on {token.unit}. It carries that user's rights, and the node refuses it if the user does not exist there.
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

// The same values from the command line, for the app and the validator in view.
function FromYourProject({ app, unit }: { app: string | null; unit: EnvUnit | null }) {
  const commands = projectCommands({ app, unit });
  return (
    <Card title="In your project" description="The same values from the command line, in the folder with sandtable.json." level={2}>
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
            Tokens are HS256 JWTs signed with upstream's public secret <code>unsafe</code>. They tell users apart but keep nobody out, so never point this
            network at anything of real value.
          </li>
          <li>Keep the token out of a browser UI, and let your dev server add it as it forwards the UI's ledger calls.</li>
        </ul>
      </div>
    </Card>
  );
}
