import { useState } from "react";
import {
  Badge,
  Button,
  Callout,
  CheckboxField,
  ConfirmDialog,
  consequences,
  Dialog,
  NetworkView,
  OBSERVED_STATUSES,
  Panel,
  PlanView,
  presentStatus,
  SelectField,
  StatusBadge,
  Table,
  TextField,
  useToast,
  type NetworkViewEdge,
  type NetworkViewNode,
  type PlanViewStep,
} from "@canton-workbench/ui";
import type { ScreenProps } from "../provisional-contracts.ts";
import styles from "./KitScreen.module.css";

const NODES: NetworkViewNode[] = [
  { id: "global", kind: "sv", status: "running" },
  ...OBSERVED_STATUSES.filter((s) => s !== "absent").map((status): NetworkViewNode => ({ id: `v-${status}`, kind: "validator", status })),
  { id: "v-new", kind: "validator", status: "absent", pending: true, detail: "added by plan" },
];
const EDGES: NetworkViewEdge[] = NODES.filter((n) => n.kind === "validator").map((n) => ({
  from: n.id,
  to: "global",
  state: n.pending ? "pending" : n.status === "running" ? "up" : n.status === "unknown" ? "unknown" : "down",
}));

const REMOVE_STEPS: PlanViewStep[] = [
  { id: "1", class: "disruptive", title: "Restart the shared processes without bank-b", state: "done" },
  { id: "2", class: "destructive", title: "Drop the databases of bank-b", unit: "bank-b", loses: "every contract and party bank-b hosts", state: "running" },
  { id: "3", class: "safe", title: "Forget the port block of bank-b", state: "pending" },
];

export function KitScreen(_props: ScreenProps) {
  const toast = useToast();
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState("bank-d");
  const nameError = /^[a-z][a-z0-9-]{0,19}$/.test(name) ? null : "Lowercase letters, digits, and hyphens, starting with a letter, at most 20.";

  return (
    <div className={styles.screen}>
      <h1 className={styles.title}>UI kit</h1>

      <Panel title="Observed statuses (PLAN.md section 7.3)">
        <div className={styles.grid}>
          {OBSERVED_STATUSES.map((status) => (
            <div key={status} className={styles.status}>
              <StatusBadge status={status} />
              <p>{presentStatus(status).meaning}</p>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Buttons and badges">
        <div className={styles.row}>
          <Button variant="primary">Primary</Button>
          <Button>Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="warn">Disruptive</Button>
          <Button variant="danger">Destructive</Button>
          <Button busy>Busy</Button>
          <Button disabled>Disabled</Button>
          <Button size="sm">Small</Button>
        </div>
        <p />
        <div className={styles.row}>
          {(["ok", "busy", "warn", "danger", "neutral", "attention", "unknown"] as const).map((tone) => (
            <Badge key={tone} tone={tone}>
              {tone}
            </Badge>
          ))}
        </div>
      </Panel>

      <div className={styles.two}>
        <Panel title="Dialogs and toasts">
          <div className={styles.row}>
            <Button onClick={() => setDialog(true)}>Open a dialog</Button>
            <Button variant="danger" onClick={() => setConfirm(true)}>
              Remove bank-b
            </Button>
            <Button onClick={() => toast.show({ title: "Copied", body: "http://127.0.0.1:20175", tone: "ok" })}>Toast</Button>
            <Button onClick={() => toast.show({ title: "The plan failed", body: "Step 4 did not finish.", tone: "danger" })}>Error toast</Button>
          </div>
          <Dialog
            open={dialog}
            onClose={() => setDialog(false)}
            title="A dialog"
            description="Native dialog element: focus is trapped, Escape closes it."
            footer={<Button onClick={() => setDialog(false)}>Close</Button>}
          >
            <p>Content goes here.</p>
          </Dialog>
          <ConfirmDialog
            open={confirm}
            title="Remove bank-b?"
            tone="danger"
            confirmLabel="Remove and drop data"
            consequences={consequences(REMOVE_STEPS, { hosts: ["canton", "splice"], expectedSeconds: 95 })}
            onConfirm={() => setConfirm(false)}
            onCancel={() => setConfirm(false)}
          />
        </Panel>

        <Panel title="Form fields">
          <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
            <TextField
              label="Validator id"
              value={name}
              onChange={(e) => setName(e.target.value)}
              hint="Becomes part of container and database names."
              error={nameError}
            />
            <SelectField
              label="Synchronizer"
              options={[
                { value: "global", label: "global (the SV's)" },
                { value: "private-1", label: "private-1 (arrives in M4)", disabled: true },
              ]}
            />
            <CheckboxField label="Start it now" hint="Otherwise it is added parked." defaultChecked />
          </form>
        </Panel>
      </div>

      <div className={styles.two}>
        <Panel title="Plan view">
          <PlanView
            title="Remove validator bank-b"
            steps={REMOVE_STEPS}
            restart={{ hosts: ["canton", "splice"], expectedSeconds: 95 }}
            meta="A plan that is running."
          />
        </Panel>
        <Panel title="Callouts">
          <div className={styles.form}>
            <Callout tone="warn" title="Restarts the shared processes">
              Every node is away for about 90 seconds.
            </Callout>
            <Callout tone="unknown" glyph="question" title="Status unknown">
              Docker could not be reached.
            </Callout>
            <Callout tone="busy" glyph="spinner" title="Restarting">
              Waiting for every node.
            </Callout>
          </div>
        </Panel>
      </div>

      <Panel title="Network view, every status">
        <NetworkView label="Every status on one network" nodes={NODES} edges={EDGES} />
      </Panel>

      <Panel title="Table" flush>
        <Table
          caption="Endpoints"
          hideCaption
          columns={[
            { id: "name", header: "Endpoint", cell: (r: { name: string; port: number }) => r.name },
            { id: "port", header: "Port", cell: (r) => r.port, align: "end" },
          ]}
          rows={[
            { name: "Ledger API", port: 20101 },
            { name: "Admin API", port: 20102 },
            { name: "JSON Ledger API", port: 20175 },
          ]}
          rowKey={(r) => r.name}
        />
      </Panel>
    </div>
  );
}
