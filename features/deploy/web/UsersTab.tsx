// Create ledger users with party rights, and list each validator's users with whether the spec has
// them. Revoking rights belongs to the permissions feature.

import { useId, useState, type FormEvent } from "react";
import type { QueryResult, WebContext } from "@sandtable/model";
import { Badge, Button, Card, Dialog, EmptyState, SelectField, Statement, Table, TextField, useToast, type Column } from "@sandtable/ui";
import { deployRoutes } from "../shared/routes.ts";
import type { UnitUsers, UserListResponse, UserRow } from "../shared/types.ts";
import { checkUserForm, describeRight, describeUserCreation, type UnitChoice, type UserForm } from "../shared/view.ts";
import { AdoptDialog, LoadingCards, PartyId, QUERY_KEYS, SpecMark, StaleCallout, UnknownCallout, errorMessage, type AdoptTarget } from "./common.tsx";
import styles from "./Deploy.module.css";

interface UsersTabProps {
  ctx: WebContext;
  validators: UnitChoice[];
  users: QueryResult<UserListResponse>;
  // The create dialog, opened from the page header.
  creating: boolean;
  onCreate: (open: boolean) => void;
}

export function UsersTab({ ctx, validators, users, creating, onCreate }: UsersTabProps) {
  const [adopting, setAdopting] = useState<AdoptTarget | null>(null);
  return (
    <div className={styles.stack}>
      <StaleCallout query={users} />
      {users.data ? (
        users.data.units.map((unit) => <UnitUsersCard key={unit.unit} unit={unit} onAdopt={setAdopting} onCreate={() => onCreate(true)} />)
      ) : users.status === "error" ? (
        <UnknownCallout title="Users unknown" reason={errorMessage(users.error)} onRetry={users.refetch} />
      ) : (
        <LoadingCards what="users" />
      )}
      <CreateUserDialog ctx={ctx} open={creating} validators={validators} onClose={() => onCreate(false)} />
      <AdoptDialog ctx={ctx} target={adopting} onClose={() => setAdopting(null)} />
    </div>
  );
}

function UnitUsersCard({ unit, onAdopt, onCreate }: { unit: UnitUsers; onAdopt: (target: AdoptTarget) => void; onCreate: () => void }) {
  if (unit.status === "unknown") return <UnknownCallout title={`Users on ${unit.unit} unknown`} reason={unit.reason} />;
  const columns: Column<UserRow>[] = [
    {
      id: "user",
      header: "User",
      width: "20%",
      cell: (row) => (
        <span className={styles.inline}>
          <span className={styles.userId}>{row.id}</span>
          {row.sandtable ? (
            <Badge tone="neutral" size="sm" title="Sandtable creates this user on every participant">
              Sandtable
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      id: "rights",
      header: "Rights",
      cell: (row) =>
        row.rights.length === 0 ? (
          <span className={styles.muted}>none</span>
        ) : (
          <span className={styles.rights}>
            {row.rights.map((right, i) => (
              <Badge key={i} tone="neutral" size="sm">
                {describeRight(right)}
              </Badge>
            ))}
          </span>
        ),
    },
    {
      id: "primary",
      header: "Primary party",
      width: "24%",
      cell: (row) => (row.primaryParty === null ? <span className={styles.muted}>none</span> : <PartyId id={row.primaryParty} />),
    },
    {
      id: "spec",
      header: "Spec",
      width: "16rem",
      cell: (row) =>
        row.sandtable ? null : (
          <SpecMark
            inSpec={row.inSpec}
            adoptable={row.adoptable}
            reason={row.notAdoptable}
            onAdd={() => onAdopt({ kind: "user", id: row.id, on: [row.unit], label: `the user "${row.id}"` })}
          />
        ),
    },
  ];
  return (
    <Card title={`Users on ${unit.unit}`} flush>
      <Table
        caption={`Users of ${unit.unit}`}
        hideCaption
        columns={columns}
        rows={unit.users}
        rowKey={(row) => row.id}
        empty={
          <EmptyState
            compact
            icon="permissions"
            title="No users"
            description={`${unit.unit} has no ledger users yet.`}
            actions={
              <Button size="sm" icon="plus" onClick={onCreate}>
                Create user
              </Button>
            }
          />
        }
      />
    </Card>
  );
}

function CreateUserDialog({ ctx, open, validators, onClose }: { ctx: WebContext; open: boolean; validators: UnitChoice[]; onClose: () => void }) {
  const toast = useToast();
  const formId = useId();
  const [form, setForm] = useState<UserForm>({ id: "", unit: "", primaryParty: "", actAs: "", readAs: "" });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = { ...form, unit: form.unit !== "" ? form.unit : (validators[0]?.id ?? "") };
  const checked = checkUserForm(current);
  const problems = touched ? checked.problems : {};
  const set = (field: keyof UserForm) => (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value });

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    if (checked.request === null) return;
    setBusy(true);
    try {
      const response = await ctx.api.call(deployRoutes.createUser, { body: checked.request });
      ctx.cache.invalidate(QUERY_KEYS.users);
      toast.show({ title: response.created ? `Created ${response.user.id}` : `Updated ${response.user.id}`, tone: "ok" });
      setForm({ ...form, id: "", actAs: "", readAs: "", primaryParty: "" });
      setTouched(false);
      onClose();
    } catch (error) {
      toast.show({ title: "User not created", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Create a user"
      description="With act-as and read-as rights. The permissions screen grants every other kind."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" icon="plus" busy={busy}>
            Create
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={(event) => void create(event)}>
        <div className={styles.pair}>
          <TextField label="User id" value={form.id} onChange={set("id")} error={problems.id} placeholder="alice-app" />
          <SelectField
            label="Validator"
            value={current.unit}
            onChange={set("unit")}
            error={problems.unit}
            options={validators.map((choice) => ({ value: choice.id, label: choice.label }))}
          />
        </div>
        <div className={styles.pair}>
          <TextField label="Act as" hint="Aliases or party ids, comma-separated" value={form.actAs} onChange={set("actAs")} />
          <TextField label="Read as" hint="Aliases or party ids, comma-separated" value={form.readAs} onChange={set("readAs")} />
        </div>
        <TextField label="Primary party" hint="Optional. An alias or a party id" value={form.primaryParty} onChange={set("primaryParty")} />
        <Statement>{describeUserCreation(current)}</Statement>
      </form>
    </Dialog>
  );
}
