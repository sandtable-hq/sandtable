// One unit: its status with the reason, intent, hosts, identity, the actions it offers, its endpoints
// with the auth warning, and a token for it. And one departed instance.

import { useState, type ReactNode } from "react";
import type { DepartedSnapshot, NetworkSnapshot, Plan, UnitSnapshot, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  Card,
  CopyButton,
  Id,
  joinNames,
  KeyValue,
  presentActivity,
  presentStatus,
  Skeleton,
  StatusBadge,
  VisuallyHidden,
} from "@sandtable/ui";
import { loadEnv, NETWORK_QUERY_KEYS } from "./api.ts";
import { CloseButton, dateTime, errorMessage } from "./common.tsx";
import { maskToken, unitToken } from "./logs.ts";
import {
  endpointLabel,
  intentLabel,
  isReplaced,
  isUnitStatus,
  kindLabel,
  openEndpoints,
  plansTouching,
  portRange,
  unitActions,
  unitDetail,
  type UnitActionName,
} from "./view-model.ts";
import styles from "./NetworkScreen.module.css";

export interface UnitPanelProps {
  ctx: WebContext;
  unit: UnitSnapshot;
  network: NetworkSnapshot;
  plans: readonly Plan[];
  onClose: () => void;
  onAction: (action: UnitActionName) => void;
  onPlanFromSpec: () => void;
  onShowPlan: (plan: Plan) => void;
}

/** A part of a panel under a small heading, set off from the part above by a hairline. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{title}</h3>
      {children}
    </section>
  );
}

export function UnitPanel({ ctx, unit, network, plans, onClose, onAction, onPlanFromSpec, onShowPlan }: UnitPanelProps) {
  const status = presentStatus(unit.status);
  const actions = unitActions(unit, plans);
  const touching = plansTouching(unit.id, plans);
  const blocked = actions.find((a) => a.blocked !== null)?.blocked ?? null;

  return (
    <Card title={unit.id} description={kindLabel(unit)} actions={<CloseButton onClose={onClose} label={`Close ${unit.id}`} />}>
      <div className={styles.stack}>
        <div className={styles.statusBlock}>
          <StatusBadge status={unit.status} detail={unitDetail(unit, network.layout)} activity={unit.activity} />
          <p className={styles.text}>{unit.statusDetail ?? status.meaning}</p>
          {unit.statusDetail ? <p className={styles.muted}>{status.meaning}</p> : null}
          {unit.activity ? <p className={styles.text}>{presentActivity(unit.activity).meaning}</p> : null}
          {!isUnitStatus(unit.status) ? (
            <p className={styles.text}>
              “{unit.status}” is not a unit status in the model. In the shared layout it describes the shared processes, whose status shows above the picture.
            </p>
          ) : null}
        </div>

        <KeyValue
          items={[
            { label: "Intent", value: intentLabel(unit, network.layout) },
            { label: "In the spec", value: unit.inSpec ? "yes" : "no, and it keeps running until its removal is approved" },
            { label: "Runs in", value: unit.hosts.length > 0 ? unit.hosts.join(", ") : "nothing, since it is left out of the running configuration" },
            { label: "Ports", value: portRange(unit), mono: unit.portBase !== null },
            {
              label: "Instance",
              value: unit.instanceId ? <Id value={unit.instanceId} what={`the instance id of ${unit.id}`} head={14} tail={6} /> : "not created yet",
            },
            {
              label: "Participant",
              value: unit.participantId ? <Id value={unit.participantId} what="the participant id" head={14} tail={6} /> : "not known yet",
            },
            {
              label: "Operator party",
              value: unit.operatorParty ? <Id value={unit.operatorParty} what="the operator party" head={14} tail={6} /> : "not known yet",
            },
          ]}
        />

        {touching.map(({ plan, what }) => (
          <Callout
            key={`${plan.id}/${what}`}
            tone="attention"
            title={`Plan “${plan.title}” ${what} ${unit.id}`}
            actions={
              <Button size="sm" onClick={() => onShowPlan(plan)}>
                Show the plan
              </Button>
            }
          />
        ))}

        {actions.length > 0 ? (
          <Section title="Change">
            <div className={styles.actionsRow}>
              {actions.map((action) => (
                <Button
                  key={action.name}
                  size="sm"
                  variant={action.name === "remove" ? "danger" : action.name === "online" ? "secondary" : "warn"}
                  disabled={action.blocked !== null}
                  title={action.blocked ?? undefined}
                  onClick={() => onAction(action.name)}
                >
                  {action.label}
                </Button>
              ))}
            </div>
            {blocked ? <p className={styles.text}>{blocked}</p> : null}
            <p className={styles.footnote}>
              Each action asks first and says what it interrupts or deletes. Parking, bringing back, and removing make a plan that runs only after you approve
              it. Taking offline and bringing online restart nothing, so they run as soon as you confirm.
            </p>
          </Section>
        ) : null}
        {unit.kind === "validator" && !unit.inSpec && unit.status !== "departed" ? (
          <Callout
            tone="attention"
            title={`${unit.id} is not in sandtable.json any more`}
            actions={
              <Button size="sm" onClick={onPlanFromSpec}>
                Make a plan from the spec
              </Button>
            }
          >
            <p>It keeps running until its removal is approved. A plan from the spec removes it. To keep it, put it back in the spec.</p>
          </Callout>
        ) : null}

        <Endpoints unit={unit} />
        <Token ctx={ctx} unit={unit} />
      </div>
    </Card>
  );
}

function Endpoints({ unit }: { unit: UnitSnapshot }) {
  const open = openEndpoints([unit]);
  return (
    <Section title="Endpoints">
      {open.length > 0 ? (
        <Callout tone="warn" title={`${joinNames(open.map((o) => endpointLabel(o.endpoint)))} ${open.length === 1 ? "has" : "have"} no auth`}>
          Anyone on this machine can call {open.length === 1 ? "it" : "them"} without a token. {open.length === 1 ? "It listens" : "They listen"} on 127.0.0.1
          only. Upstream ships the Admin API this way.
        </Callout>
      ) : null}
      {unit.endpoints.length === 0 ? (
        <p className={styles.muted}>None yet. A unit publishes its endpoints once it is created.</p>
      ) : (
        <ul className={styles.endpoints}>
          {unit.endpoints.map((endpoint) => (
            <li key={endpoint.name} className={styles.endpoint}>
              <span className={styles.endpointName}>
                <span>{endpointLabel(endpoint)}</span>
                {endpoint.auth === "none" ? (
                  <Badge tone="warn" size="sm" glyph="triangle" title="Anyone on this machine can call it. It listens on 127.0.0.1 only.">
                    no auth
                  </Badge>
                ) : (
                  <Badge tone="neutral" size="sm" title="Every request needs a token.">
                    token
                  </Badge>
                )}
                <span className={styles.protocol}>{endpoint.protocol === "grpc" ? "gRPC" : "HTTP"}</span>
              </span>
              <code className={styles.address}>{endpoint.address}</code>
              <CopyButton text={endpoint.address} what={`the ${endpointLabel(endpoint)} address`} className={styles.endpointCopy} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Token({ ctx, unit }: { ctx: WebContext; unit: UnitSnapshot }) {
  const env = ctx.useQuery(NETWORK_QUERY_KEYS.env, (signal) => loadEnv(ctx.api, signal));
  const [shown, setShown] = useState(false);
  const token = unitToken(env.data, unit.id);

  return (
    <Section title="Token">
      {token ? (
        <>
          <div className={styles.token}>
            <code aria-label={shown ? "Admin token" : "Admin token, hidden"}>{shown ? token.token : maskToken(token.token)}</code>
            <Button size="sm" variant="ghost" onClick={() => setShown(!shown)}>
              {shown ? "Hide" : "Show"}
            </Button>
            <CopyButton text={token.token} what={`the admin token of ${unit.id}`} />
          </div>
          <p className={styles.footnote}>
            An admin token for this unit’s Ledger API, for the audience <code className={styles.inlineCode}>{token.audience}</code>. It is signed with
            upstream’s public secret, so it tells users apart but does not keep anyone out. Never point this network at anything of real value.
          </p>
        </>
      ) : env.status === "error" ? (
        <Callout
          tone="unknown"
          glyph="question"
          title="Token unknown"
          actions={
            <Button size="sm" icon="refresh" onClick={env.refetch}>
              Try again
            </Button>
          }
        >
          <p>{errorMessage(env.error)}</p>
        </Callout>
      ) : env.data ? (
        <div className={styles.note}>
          <p className={styles.muted}>None yet. The daemon lists a token for a unit once the unit is created.</p>
          <Button size="sm" variant="ghost" icon="refresh" onClick={env.refetch} busy={env.fetching}>
            Look again
          </Button>
        </div>
      ) : (
        <div role="status" aria-busy="true">
          <VisuallyHidden>Loading the token…</VisuallyHidden>
          <Skeleton height={36} />
        </div>
      )}
    </Section>
  );
}

export function DepartedPanel({ departed, network, onClose }: { departed: DepartedSnapshot; network: NetworkSnapshot; onClose: () => void }) {
  const replaced = isReplaced(network, departed);
  return (
    <Card title={departed.id} description="Departed unit" actions={<CloseButton onClose={onClose} label={`Close ${departed.id}`} />}>
      <div className={styles.stack}>
        <div className={styles.statusBlock}>
          <StatusBadge status="departed" detail={replaced ? "old instance" : null} />
          <p className={styles.text}>
            {presentStatus("departed").meaning}
            {replaced ? ` A unit named ${departed.id} was added again. It is a new instance with a new identity, so the SV lists a license for each.` : null}
          </p>
        </div>
        <KeyValue
          items={[
            { label: "Removed", value: dateTime(departed.removedAt) },
            { label: "Instance", value: <Id value={departed.instanceId} what={`the instance id of ${departed.id}`} head={14} tail={6} /> },
            {
              label: "Participant",
              value: departed.participantId ? <Id value={departed.participantId} what="the participant id" head={14} tail={6} /> : "unknown",
            },
          ]}
        />
      </div>
    </Card>
  );
}
