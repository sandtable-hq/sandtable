// An app's panel (PLAN.md v6, phase A7): the app spec it comes from, the validators that run it with
// their status, and the parties, users, and DARs its spec declares. Selecting a validator opens its
// own panel.

import type { AppDef, NetworkSnapshot } from "@sandtable/model";
import { Button, Card, CopyButton, Id, KeyValue, StatusBadge } from "@sandtable/ui";
import { CloseButton } from "./common.tsx";
import { unitDetail } from "./view-model.ts";
import styles from "./NetworkScreen.module.css";

export interface AppPanelProps {
  app: AppDef;
  network: NetworkSnapshot;
  onSelectUnit: (id: string) => void;
  onClose: () => void;
  // Sets the app filter to this app alone. Absent when it is already so.
  onShowOnly?: (() => void) | undefined;
  // Opens Connect at this app's endpoints.
  onConnect: () => void;
}

function sourceOf(app: AppDef): string {
  return app.source.kind === "url" ? app.source.url : app.source.path;
}

export function AppPanel({ app, network, onSelectUnit, onClose, onShowOnly, onConnect }: AppPanelProps) {
  const source = sourceOf(app);
  return (
    <Card
      title={app.title}
      description={app.title === app.id ? "App" : `App ${app.id}`}
      actions={<CloseButton onClose={onClose} label={`Close ${app.title}`} />}
    >
      <div className={styles.stack}>
        <KeyValue
          items={[
            {
              label: "Spec",
              value: (
                <span className={styles.badgeRow}>
                  <code className={styles.inlineCode}>{source}</code>
                  <CopyButton text={source} what={`where app ${app.id}'s spec is`} />
                </span>
              ),
            },
            ...(app.source.kind === "url"
              ? [{ label: "sha256", value: <Id value={app.source.sha256} what={`the sha256 of app ${app.id}'s spec`} head={12} tail={6} /> }]
              : []),
            {
              label: "Read from",
              value: app.source.kind === "url" ? "A download, checked against its sha256. Sandtable never writes it" : "A file on this machine",
            },
          ]}
        />
        <section className={styles.section} aria-labelledby={`app-${app.id}-validators`}>
          <h3 id={`app-${app.id}-validators`} className={styles.sectionTitle}>
            Validators
          </h3>
          <ul className={styles.appUnits}>
            {app.validators.map((id) => {
              const unit = network.units.find((item) => item.id === id);
              return (
                <li key={id}>
                  <button type="button" className={styles.linkButton} onClick={() => onSelectUnit(id)}>
                    {id}
                  </button>
                  {unit ? (
                    <StatusBadge status={unit.status} detail={unitDetail(unit, network.layout)} />
                  ) : (
                    <span className={styles.muted}>not created yet</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
        <Names title="Parties" what="parties" names={app.parties} id={`app-${app.id}-parties`} />
        <Names title="Users" what="ledger users" names={app.users} id={`app-${app.id}-users`} />
        <Names title="DARs" what="DARs" names={app.dars} id={`app-${app.id}-dars`} mono />
        <div className={styles.badgeRow}>
          <Button size="sm" icon="plug" onClick={onConnect}>
            Endpoints on Connect
          </Button>
          {onShowOnly ? (
            <Button
              size="sm"
              variant="ghost"
              icon="filter"
              onClick={onShowOnly}
              title="Every screen shows this app's validators, parties, users, DARs, and transactions only"
            >
              Show only this app
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function Names({ title, what, names, id, mono = false }: { title: string; what: string; names: readonly string[]; id: string; mono?: boolean }) {
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h3 id={id} className={styles.sectionTitle}>
        {title}
      </h3>
      {names.length === 0 ? (
        <p className={styles.muted}>Its spec declares no {what}.</p>
      ) : (
        <ul className={styles.lines}>
          {names.map((name) => (
            <li key={name}>{mono ? <code className={styles.inlineCode}>{name}</code> : name}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
