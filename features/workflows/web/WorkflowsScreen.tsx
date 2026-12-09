// The Workflows screen (milestone W, phase W1): each app's workflows as boards, from the workflow
// specs its app spec lists. With more than one, a picker at the top shows every workflow as a card,
// grouped by app. The chosen workflow's board shows each step in the color of the role that acts;
// the selected step's details and the matrix of who acts in and sees each step are under it.
// Problems in the specs are listed above, each with its file and path.

import type { ReactNode } from "react";
import type { QueryResult, ScreenProps, WebContext, WorkflowDef, WorkflowStep } from "@sandtable/model";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  cx,
  EmptyState,
  Icon,
  KeyValue,
  PageHeader,
  RoleBadge,
  roleSlots,
  roleStyle,
  Skeleton,
  WorkflowBoard,
  WorkflowMatrix,
  type KeyValueItem,
  type RoleSlot,
} from "@sandtable/ui";
import {
  actionOf,
  boardOf,
  conditionWords,
  matrixCell,
  matrixColumns,
  parseWorkflowPath,
  pickerGroups,
  selectedStep,
  transactionsHref,
  workflowPath,
  workflowsKeys,
  workflowsRoutes,
  type NameCheck,
  type PickerCard,
  type WorkflowsResponse,
} from "../shared/index.ts";
import styles from "./Workflows.module.css";

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const keyOf = (workflow: Pick<WorkflowDef, "app" | "id">) => `${workflow.app}/${workflow.id}`;

export function WorkflowsScreen({ ctx, route }: ScreenProps) {
  const query = ctx.useQuery(workflowsKeys.list, (signal) => ctx.api.call(workflowsRoutes.list, { signal }));
  const filter = ctx.useAppFilter();
  const location = parseWorkflowPath(route.rest, route.search);
  const all = query.data?.workflows ?? [];
  const shown = filter.selected.length === 0 ? all : all.filter((workflow) => filter.selected.includes(workflow.app));
  const current = shown.find((workflow) => workflow.app === location.app && workflow.id === location.id) ?? shown[0] ?? null;
  const open = (workflow: Pick<WorkflowDef, "app" | "id">, step?: string | null) =>
    ctx.navigate(`${route.base}${workflowPath(workflow.app, workflow.id, step)}`, { replace: step !== undefined });

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Workflows"
        description="The designed steps of each app's workflows: who acts, who is expected to see each step, and what comes in disclosed, from the workflow specs the app specs list."
        meta={query.data ? <Facts data={query.data} /> : null}
        actions={
          <Button variant="ghost" size="sm" icon="refresh" onClick={query.refetch} busy={query.fetching}>
            Read again
          </Button>
        }
      />
      <Body
        ctx={ctx}
        query={query}
        shown={shown}
        current={current}
        step={location.step}
        filtered={filter.selected.length > 0 && all.length > 0}
        open={open}
        hrefOf={(workflow) => `${route.base}${workflowPath(workflow.app, workflow.id)}`}
      />
    </div>
  );
}

function Facts({ data }: { data: WorkflowsResponse }) {
  return (
    <KeyValue
      layout="inline"
      items={[
        { label: "Workflow specs", value: String(data.workflows.length) },
        { label: "Names", value: namesWords(data.names) },
        { label: "Problems", value: String(data.problems.length) },
      ]}
    />
  );
}

function namesWords(names: NameCheck | null): string {
  if (names === null) return "nothing to check";
  return names.checked ? `checked against ${names.dars} DAR${names.dars === 1 ? "" : "s"}` : "not checked";
}

interface BodyProps {
  ctx: WebContext;
  query: QueryResult<WorkflowsResponse>;
  shown: WorkflowDef[];
  current: WorkflowDef | null;
  step: string | null;
  filtered: boolean;
  open: (workflow: Pick<WorkflowDef, "app" | "id">, step?: string | null) => void;
  hrefOf: (workflow: Pick<WorkflowDef, "app" | "id">) => string;
}

function Body({ ctx, query, shown, current, step, filtered, open, hrefOf }: BodyProps) {
  if (query.error && !query.data)
    return (
      <Callout
        tone="unknown"
        title="The workflow specs could not be read"
        actions={
          <Button size="sm" icon="refresh" onClick={query.refetch}>
            Read again
          </Button>
        }
      >
        {errorMessage(query.error)}
      </Callout>
    );
  if (!query.data)
    return (
      <div className={styles.stack} aria-busy="true">
        <Skeleton height={360} />
        <Skeleton height={220} />
      </div>
    );
  const { problems, names } = query.data;
  return (
    <div className={styles.stack}>
      {shown.length > 1 && current !== null ? <Picker ctx={ctx} shown={shown} problems={problems} current={current} open={open} hrefOf={hrefOf} /> : null}
      {problems.length > 0 ? <Problems problems={problems} /> : null}
      {names !== null && !names.checked ? (
        <Callout tone="unknown" title="Template, interface, and choice names are not checked yet">
          Sandtable checks them against the network's DARs, and could not read them: {names.reason}.
        </Callout>
      ) : null}
      {current === null ? (
        <Card>
          <EmptyState
            icon="workflow"
            title={filtered ? "The selected apps list no workflow" : "No workflow specs yet"}
            description={
              <>
                An app lists its workflow specs in its app spec, as <code>{'"workflows": [{ "path": "./workflows/dvp.json" }]'}</code>. Each spec is a file that
                says who acts in each step, who is expected to see it, and what comes in disclosed. Agents write them well: Sandtable's MCP server gives them
                the format in <code>docs_read</code>, page <code>reference/workflow-spec-fields</code>, and checks their files with <code>workflows_check</code>
                .
              </>
            }
          />
        </Card>
      ) : (
        <Workflow key={keyOf(current)} ctx={ctx} workflow={current} step={step} onStep={(id) => open(current, id)} />
      )}
    </div>
  );
}

interface PickerProps {
  ctx: WebContext;
  shown: WorkflowDef[];
  problems: WorkflowsResponse["problems"];
  current: WorkflowDef;
  open: (workflow: Pick<WorkflowDef, "app" | "id">) => void;
  hrefOf: (workflow: Pick<WorkflowDef, "app" | "id">) => string;
}

/** Every workflow as a card, grouped by app: what it is for, its roles' colors, and its size. */
function Picker({ ctx, shown, problems, current, open, hrefOf }: PickerProps) {
  const filter = ctx.useAppFilter();
  const groups = pickerGroups(shown, problems);
  return (
    <nav className={styles.picker} aria-label="Workflows">
      {groups.map((group) => (
        <section key={group.app} className={styles.pickerGroup} aria-label={filter.titleOf(group.app)}>
          <h2 className={styles.pickerHead}>
            <Icon name="apps" size={14} />
            <span>{filter.titleOf(group.app)}</span>
            <span className={styles.pickerCount}>
              {group.cards.length} workflow{group.cards.length === 1 ? "" : "s"}
            </span>
          </h2>
          <ul className={styles.cards}>
            {group.cards.map((card) => (
              <li key={card.id}>
                <PickerCardLink card={card} selected={card.app === current.app && card.id === current.id} href={hrefOf(card)} onOpen={() => open(card)} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

function PickerCardLink({ card, selected, href, onOpen }: { card: PickerCard; selected: boolean; href: string; onOpen: () => void }) {
  const slots = roleSlots(card.roles);
  return (
    <a
      className={styles.card}
      href={href}
      aria-current={selected ? "page" : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen();
      }}
    >
      <span className={styles.cardTop}>
        <span className={styles.cardMark} aria-hidden="true">
          <Icon name="workflow" size={16} />
        </span>
        <span className={styles.cardTitle}>{card.title}</span>
        {card.problems > 0 ? (
          <Badge tone="warn" glyph="triangle" size="sm">
            {card.problems} problem{card.problems === 1 ? "" : "s"}
          </Badge>
        ) : null}
      </span>
      <span className={styles.cardSummary}>{card.summary}</span>
      <span className={styles.cardMeta}>
        <span className={styles.dots} aria-hidden="true">
          {card.roles.map((role) => (
            <span key={role} className={styles.dot} style={roleStyle(slots.get(role))} />
          ))}
        </span>
        <span>
          {card.roles.length} role{card.roles.length === 1 ? "" : "s"} · {card.steps} step{card.steps === 1 ? "" : "s"} · {card.outcomes} outcome
          {card.outcomes === 1 ? "" : "s"}
        </span>
      </span>
    </a>
  );
}

function Problems({ problems }: { problems: WorkflowsResponse["problems"] }) {
  return (
    <Callout tone="warn" title={`${problems.length} problem${problems.length === 1 ? "" : "s"} in the workflow specs`}>
      <p className={styles.lead}>A spec with a broken rule is not drawn until it is fixed. A name the DARs lack is listed, and its spec is still drawn.</p>
      <ul className={styles.problems}>
        {problems.map((problem, index) => (
          <li key={index}>
            <code>
              {problem.file ?? "sandtable.json"}
              {problem.path ? ` ${problem.path}` : ""}
            </code>
            <span>{problem.message}</span>
          </li>
        ))}
      </ul>
    </Callout>
  );
}

interface WorkflowProps {
  ctx: WebContext;
  workflow: WorkflowDef;
  step: string | null;
  onStep: (id: string) => void;
}

// More matrix columns than this, and the matrix goes under the step's details, full width.
const WIDE_MATRIX = 4;

function Workflow({ ctx, workflow, step, onStep }: WorkflowProps) {
  const filter = ctx.useAppFilter();
  const board = boardOf(workflow);
  const slots = roleSlots(workflow.roles.map((role) => role.id));
  const selected = selectedStep(workflow, step);
  const columns = matrixColumns(workflow);
  const selectedColumn = selected === null ? null : (columns.find((column) => column.step === selected.id)?.id ?? null);
  const file = workflow.source.kind === "url" ? workflow.source.url : workflow.source.path;

  return (
    <>
      <Card
        title={workflow.title}
        description={workflow.summary}
        actions={
          <span className={styles.source}>
            <Badge tone="neutral" icon="apps">
              {filter.titleOf(workflow.app)}
            </Badge>
            <code title="The workflow spec's file, from sandtable.json">{file}</code>
            <ButtonLink
              size="sm"
              variant="secondary"
              icon="ledger"
              href={transactionsHref(workflow) ?? ""}
              onNavigate={(to) => ctx.navigate(to)}
              title="The transactions Sandtable matched to this workflow's steps, on the Ledger's Live view"
            >
              Transactions
            </ButtonLink>
          </span>
        }
        flush
      >
        <div className={styles.roles}>
          {workflow.roles.map((role) => (
            <RoleBadge key={role.id} label={role.title} slot={slots.get(role.id)} party={role.party} />
          ))}
        </div>
        <div className={styles.board}>
          <WorkflowBoard
            label={workflow.title}
            roles={board.roles}
            steps={board.steps}
            links={board.links}
            selectedId={selected?.id ?? null}
            onSelect={onStep}
          />
        </div>
      </Card>
      {/* The matrix gets the full width when a workflow has more columns than fit beside the details. */}
      <div className={cx(styles.split, columns.length > WIDE_MATRIX && styles.stacked)}>
        {selected ? (
          <StepDetails workflow={workflow} step={selected} slots={slots} appTitle={filter.titleOf} onStep={onStep} onNavigate={(to) => ctx.navigate(to)} />
        ) : (
          <span />
        )}
        <Card title="Who sees what" description="A row per role, and a column per step and per leg of a step's transaction, as the spec expects.">
          <WorkflowMatrix
            label={`Who acts in and sees each step of ${workflow.title}`}
            roles={board.roles}
            columns={columns}
            cell={(role, column) => matrixCell(workflow, role, column)}
            selectedColumn={selectedColumn}
            onSelectColumn={(column) => onStep(columns.find((item) => item.id === column)?.step ?? column)}
          />
        </Card>
      </div>
    </>
  );
}

interface StepDetailsProps {
  workflow: WorkflowDef;
  step: WorkflowStep;
  slots: Map<string, RoleSlot | null>;
  appTitle: (id: string) => string;
  onStep: (id: string) => void;
  onNavigate: (to: string) => void;
}

function StepDetails({ workflow, step, slots, appTitle, onStep, onNavigate }: StepDetailsProps) {
  const role = (id: string) => {
    const found = workflow.roles.find((item) => item.id === id);
    return <RoleBadge key={id} label={found?.title ?? id} slot={slots.get(id)} party={found?.party} />;
  };
  const titleOf = (id: string) => workflow.steps.find((item) => item.id === id)?.title ?? id;
  const roleTitle = (id: string) => workflow.roles.find((item) => item.id === id)?.title ?? id;
  const items: KeyValueItem[] = [];
  if (step.actor) items.push({ label: "Acts", value: role(step.actor) });
  if (step.create) items.push({ label: "Creates", value: <Name name={step.create.template} /> });
  if (step.exercise)
    items.push({
      label: "Exercises",
      value: (
        <span className={styles.code}>
          <code>{step.exercise.choice}</code> on <Name name={step.exercise.template ?? step.exercise.interface ?? ""} />
          {step.exercise.interface ? " (interface)" : ""}
        </span>
      ),
    });
  if (step.where?.length) items.push({ label: "Only when", value: <Conditions owner={step} /> });
  if (step.disclosed?.length)
    items.push({
      label: "Disclosed",
      value: (
        <ul className={styles.list}>
          {step.disclosed.map((item, index) => (
            <li key={index}>
              <Icon name="contract-in" size={14} />
              <span>
                {item.contract}, from {appTitle(item.from)}
              </span>
            </li>
          ))}
        </ul>
      ),
    });
  if (step.visibleTo?.length) items.push({ label: "Expected to see it", value: <span className={styles.badges}>{step.visibleTo.map(role)}</span> });
  if (step.inside?.length) {
    const root = actionOf(step);
    items.push({
      label: "Legs",
      value: (
        <div className={styles.legsBlock}>
          <p className={styles.legsLead}>
            What happens inside {root ? <code>{root}</code> : "the step's transaction"}, in the same transaction. Each leg has its own witnesses: a role that
            does not see a leg never learns of it.
          </p>
          <ol className={styles.legs}>
            {step.inside.map((leg) => {
              const actor = leg.actor ?? step.actor;
              return (
                <li key={leg.id} className={styles.leg} style={roleStyle(actor ? slots.get(actor) : null)}>
                  <span className={styles.legHead}>
                    <Icon name={leg.create ? "plus" : "bolt"} size={14} />
                    <span className={styles.legTitle}>{leg.title}</span>
                  </span>
                  {/* One sentence: the verb, what it acts on, and the role it acts as. */}
                  <span className={styles.legDoes}>
                    {leg.create ? "creates" : "exercises"}{" "}
                    {leg.exercise ? (
                      <>
                        <code>{leg.exercise.choice}</code> on <Name name={leg.exercise.template ?? leg.exercise.interface ?? ""} />
                        {leg.exercise.interface ? " (interface)" : ""}
                      </>
                    ) : leg.create ? (
                      <Name name={leg.create.template} />
                    ) : null}
                    {actor ? <> as {role(actor)}</> : null}
                  </span>
                  <dl className={styles.legFacts}>
                    {leg.where?.length ? (
                      <>
                        <dt>Only when</dt>
                        <dd>
                          <Conditions owner={leg} />
                        </dd>
                      </>
                    ) : null}
                    {/* Only the step's actor submits: a leg acting as another role runs on that role's authority, given in advance. */}
                    {actor && step.actor && actor !== step.actor ? (
                      <>
                        <dt>Authority</dt>
                        <dd>
                          {roleTitle(actor)} submits nothing. {roleTitle(step.actor)} submits the transaction, and {roleTitle(actor)}'s authority comes from its
                          signature on a contract the transaction exercises a choice on.
                        </dd>
                      </>
                    ) : null}
                    <dt>Seen by</dt>
                    <dd className={styles.badges}>{leg.visibleTo.map(role)}</dd>
                    {leg.disclosed?.length ? (
                      <>
                        <dt>Disclosed</dt>
                        <dd>
                          <ul className={styles.list}>
                            {leg.disclosed.map((item, index) => (
                              <li key={index}>
                                <Icon name="contract-in" size={14} />
                                <span>
                                  {item.contract}, from {appTitle(item.from)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </dd>
                      </>
                    ) : null}
                  </dl>
                </li>
              );
            })}
          </ol>
        </div>
      ),
    });
  }
  if (step.reachedBy?.length)
    items.push({
      label: "Reached by",
      value: (
        <ul className={styles.list}>
          {step.reachedBy.map((reach, index) => (
            <li key={index}>
              {reach.deadline !== undefined ? (
                <>
                  <Icon name="clock" size={14} />
                  <span>{reach.deadline}</span>
                </>
              ) : (
                // One flex item, so the choice and its actor wrap as words do.
                <span>
                  <code>{reach.exercise?.choice}</code> by {reach.actor ? role(reach.actor) : null}
                </span>
              )}
            </li>
          ))}
        </ul>
      ),
    });
  if (step.next?.length)
    items.push({
      label: "Next",
      value: (
        <span className={styles.badges}>
          {step.next.map((id) => (
            <Button key={id} size="sm" variant="secondary" iconEnd="chevron-right" onClick={() => onStep(id)}>
              {titleOf(id)}
            </Button>
          ))}
        </span>
      ),
    });

  const transactions = transactionsHref(workflow, step);
  if (transactions !== null)
    items.push({
      label: "On the ledger",
      value: (
        <ButtonLink size="sm" variant="secondary" icon="ledger" href={transactions} onNavigate={onNavigate}>
          Transactions of this step
        </ButtonLink>
      ),
    });

  const badge: ReactNode =
    step.outcome !== undefined ? (
      <Badge tone={step.outcome === "success" ? "ok" : "neutral"} icon={step.outcome === "success" ? "check-circle" : "flag"}>
        {step.outcome === "success" ? "outcome: success" : "outcome"}
      </Badge>
    ) : (
      <Badge tone="neutral" icon={step.create ? "plus" : "bolt"}>
        {step.create ? "creates" : "exercises"}
      </Badge>
    );
  return (
    <Card title={step.title} description={step.summary} actions={badge}>
      <KeyValue layout="columns" items={items} />
    </Card>
  );
}

/** The conditions a transaction meets to be a step or a leg, one per line, each a field and its values. */
function Conditions({ owner }: { owner: Pick<WorkflowStep, "create" | "where"> }) {
  return (
    <ul className={styles.list}>
      {(owner.where ?? []).map((condition, index) => {
        const words = conditionWords(condition, owner);
        return (
          <li key={index}>
            <Icon name="filter" size={14} />
            <span>
              <code>{words.field}</code> of {words.where} {words.values.length === 1 ? "is" : "is one of"}{" "}
              {words.values.map((value, n) => (
                <span key={n}>
                  {n > 0 ? ", " : ""}
                  <code>{value}</code>
                </span>
              ))}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** A template or interface by package name: the package quiet, the module and entity in front. */
function Name({ name }: { name: string }) {
  const body = name.slice(1);
  const at = body.indexOf(":");
  return (
    <span className={styles.name} title={name}>
      <code>{body.slice(at + 1)}</code>
      <span className={styles.muted}> in {body.slice(0, at)}</span>
    </span>
  );
}
