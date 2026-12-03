// Users and their rights, one card per validator. Rights are chips: green when the spec declares
// them, dashed when the spec declares them and the node does not have them. Granting and revoking
// state what changes before they run, and revoking and deleting state what stops working.

import { useEffect, useId, useState, type FormEvent } from "react";
import type { LedgerRight, QueryResult, ScreenRoute, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  Dialog,
  EmptyState,
  Icon,
  IconButton,
  SelectField,
  Statement,
  StatusGlyph,
  Table,
  TextField,
  useToast,
  VisuallyHidden,
  type Column,
} from "@sandtable/ui";
import { formatRight, isPartyRightKind, type RightKind } from "../shared/rights.ts";
import { permissionsRoutes } from "../shared/routes.ts";
import type { AdoptUserResponse, DeleteUserResponse, PartyRef, RevokeResponse, UnitUsersView, UserView, UsersResponse } from "../shared/types.ts";
import { LoadingCards, QUERY_KEYS, SpecMark, StaleCallout, UnknownCallout, Working, errorMessage } from "./common.tsx";
import {
  RIGHT_KIND_OPTIONS,
  checkCreateUserForm,
  describeCreation,
  grantPreview,
  partyNamer,
  rightChips,
  tryLink,
  type Chip,
  type CreateUserForm,
  type GrantForm,
} from "./view.ts";
import styles from "./Permissions.module.css";

interface GrantTarget {
  user: UserView;
  parties: PartyRef[];
}

interface RevokeTarget {
  user: UserView;
  right: LedgerRight;
  label: string;
}

function refresh(ctx: WebContext): void {
  ctx.cache.invalidate(QUERY_KEYS.users);
  ctx.cache.invalidate(QUERY_KEYS.parties);
}

export function UsersTab({
  ctx,
  route,
  users,
  creating,
  onCreate,
}: {
  ctx: WebContext;
  route: ScreenRoute;
  users: QueryResult<UsersResponse>;
  // The create dialog, opened from the page header.
  creating: boolean;
  onCreate: (open: boolean) => void;
}) {
  const [granting, setGranting] = useState<GrantTarget | null>(null);
  const [revoking, setRevoking] = useState<RevokeTarget | null>(null);
  const [adopting, setAdopting] = useState<UserView | null>(null);
  const [deleting, setDeleting] = useState<UserView | null>(null);
  const units = users.data?.units ?? [];
  return (
    <div className={styles.stack}>
      <StaleCallout query={users} what="These lists" />
      {users.data ? (
        <>
          <ChipLegend />
          {units.map((unit) => (
            <UnitUsersCard
              key={unit.unit}
              ctx={ctx}
              base={route.base}
              unit={unit}
              onGrant={setGranting}
              onRevoke={setRevoking}
              onAdopt={setAdopting}
              onDelete={setDeleting}
              onCreate={() => onCreate(true)}
            />
          ))}
        </>
      ) : users.status === "error" ? (
        <UnknownCallout title="Users unknown" reason={errorMessage(users.error)} onRetry={users.refetch} />
      ) : (
        <LoadingCards what="Reading the users of every validator" />
      )}
      <CreateUserDialog ctx={ctx} open={creating} units={units} onClose={() => onCreate(false)} />
      <GrantDialog ctx={ctx} target={granting} onClose={() => setGranting(null)} />
      <RevokeDialog ctx={ctx} target={revoking} onClose={() => setRevoking(null)} />
      <AdoptDialog ctx={ctx} target={adopting} onClose={() => setAdopting(null)} />
      <DeleteDialog ctx={ctx} target={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

// What the chips' looks mean, said once above the lists so no chip depends on color alone.
function ChipLegend() {
  return (
    <p className={styles.legend}>
      <span className={styles.legendItem}>
        <span className={`${styles.chip} ${styles.chipSpec}`}>
          <StatusGlyph shape="dot" />
          right
        </span>
        in the spec
      </span>
      <span className={styles.legendItem}>
        <span className={styles.chip}>right</span>
        not in the spec
      </span>
      <span className={styles.legendItem}>
        <span className={`${styles.chip} ${styles.chipMissing}`}>
          <StatusGlyph shape="ring" />
          right
        </span>
        in the spec, not on the node
      </span>
    </p>
  );
}

interface UnitCardProps {
  ctx: WebContext;
  base: string;
  unit: UnitUsersView;
  onGrant: (target: GrantTarget) => void;
  onRevoke: (target: RevokeTarget) => void;
  onAdopt: (user: UserView) => void;
  onDelete: (user: UserView) => void;
  onCreate: () => void;
}

function UnitUsersCard({ ctx, base, unit, onGrant, onRevoke, onAdopt, onDelete, onCreate }: UnitCardProps) {
  if (unit.status === "unknown") return <UnknownCallout title={`Users on ${unit.unit} unknown`} reason={unit.reason} />;
  const name = partyNamer(unit.parties);
  const columns: Column<UserView>[] = [
    {
      id: "user",
      header: "User",
      width: "20%",
      cell: (user) => (
        <span className={styles.inline}>
          <span className={styles.userId}>{user.id}</span>
          {user.sandtable !== null ? (
            <Badge tone="neutral" size="sm" title={user.sandtable}>
              Sandtable
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      id: "rights",
      header: "Rights",
      cell: (user) => (
        <RightChips user={user} chips={rightChips(user, name)} onRevoke={(chip) => chip.right && onRevoke({ user, right: chip.right, label: chip.label })} />
      ),
    },
    {
      id: "spec",
      header: "Spec",
      width: "15rem",
      cell: (user) =>
        user.sandtable !== null ? null : <SpecMark inSpec={user.inSpec} adoptable={user.adoptable} reason={user.notAdoptable} onAdd={() => onAdopt(user)} />,
    },
    {
      id: "actions",
      header: <VisuallyHidden>Actions</VisuallyHidden>,
      align: "end",
      width: "12rem",
      cell: (user) => {
        const to = tryLink(base, { unit: unit.unit, user: user.id });
        return (
          <span className={styles.rowActions}>
            <Button size="sm" icon="plus" onClick={() => onGrant({ user, parties: unit.parties })}>
              Grant
            </Button>
            <ButtonLink
              href={to}
              size="sm"
              aria-label={`Try as ${user.id}`}
              title="Ask what this user may do, and prove it with its own token"
              onNavigate={(href) => ctx.navigate(href)}
            >
              Try
            </ButtonLink>
            {user.deletable ? (
              <IconButton icon="trash" size="sm" label={`Delete ${user.id}`} onClick={() => onDelete(user)} />
            ) : (
              // Keeps the buttons of every row in the same place.
              <span className={styles.iconSpace} aria-hidden="true" />
            )}
          </span>
        );
      },
    },
  ];
  return (
    <Card
      title={`Users on ${unit.unit}`}
      flush
      footer={
        unit.missing.length > 0 ? (
          <p className={styles.footerNote}>
            <Icon name="info" size={14} />
            <span>
              The spec declares {unit.missing.join(", ")} on {unit.unit}, and the node does not have {unit.missing.length === 1 ? "it" : "them"} yet. Apply the
              spec to create {unit.missing.length === 1 ? "it" : "them"}.
            </span>
          </p>
        ) : undefined
      }
    >
      <Table
        caption={`Users of ${unit.unit}`}
        hideCaption
        columns={columns}
        rows={unit.users}
        rowKey={(user) => user.id}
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

function RightChips({ user, chips, onRevoke }: { user: UserView; chips: Chip[]; onRevoke: (chip: Chip) => void }) {
  if (chips.length === 0) return <span className={styles.muted}>no rights, so every request is refused</span>;
  return (
    <span className={styles.chips}>
      {chips.map((chip) => (
        <span key={chip.key} className={`${styles.chip} ${!chip.onNode ? styles.chipMissing : chip.inSpec ? styles.chipSpec : ""}`} title={chip.title}>
          {!chip.onNode ? <StatusGlyph shape="ring" /> : chip.inSpec ? <StatusGlyph shape="dot" /> : null}
          {chip.label}
          {!chip.onNode ? <span className={styles.chipMark}>· in spec, not on node</span> : null}
          {chip.onNode && chip.revocable ? (
            <IconButton icon="x" size="xs" label={`Revoke "${chip.label}" from ${user.id}`} onClick={() => onRevoke(chip)} />
          ) : null}
        </span>
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------

const OTHER_PARTY = "\u0000other";

function GrantDialog({ ctx, target, onClose }: { ctx: WebContext; target: GrantTarget | null; onClose: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<RightKind>("actAs");
  const [choice, setChoice] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setKind("actAs");
    setChoice("");
    setTyped("");
  }, [target]);
  if (target === null) return <Dialog open={false} onClose={onClose} title="Grant a right" />;

  const parties = target.parties;
  const name = partyNamer([...parties]);
  const form: GrantForm = { kind, party: choice === OTHER_PARTY ? typed : choice };
  const preview = grantPreview(target.user, form, parties, name);

  async function grant(): Promise<void> {
    if (target === null || preview.right === null) return;
    setBusy(true);
    try {
      const result = await ctx.api.call(permissionsRoutes.grant, { body: { user: target.user.id, on: target.user.unit, rights: formatRight(preview.right) } });
      refresh(ctx);
      toast.show({ title: result.granted.length > 0 ? `Granted to ${result.user}` : "Nothing to grant", body: result.statement.join(" "), tone: "ok" });
      onClose();
    } catch (error) {
      toast.show({ title: "Not granted", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`Grant a right to ${target.user.id}`}
      description={`On ${target.user.unit}. Granting adds access without interrupting anything.`}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={preview.right === null} onClick={() => void grant()}>
            Grant
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        <SelectField label="Right" value={kind} onChange={(event) => setKind(event.target.value as RightKind)} options={RIGHT_KIND_OPTIONS} />
        {isPartyRightKind(kind) ? (
          <>
            <SelectField
              label="Party"
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              error={choice === "" ? undefined : preview.error}
              options={[
                { value: "", label: "Choose a party" },
                ...parties.map((party) => ({ value: party.id, label: party.alias ?? party.id })),
                { value: OTHER_PARTY, label: "A party hosted elsewhere, by id" },
              ]}
            />
            {choice === OTHER_PARTY ? (
              <TextField label="Party id" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="alice::1220…" />
            ) : null}
          </>
        ) : null}
        {preview.statement.length > 0 ? (
          <Statement>
            <ul>
              {preview.statement.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Statement>
        ) : null}
      </div>
    </Dialog>
  );
}

type RevokePreview = { status: "loading" } | { status: "ready"; response: RevokeResponse } | { status: "error"; message: string };

// Asks the daemon what revoking would stop, shows it, and revokes only after that is confirmed.
function RevokeDialog({ ctx, target, onClose }: { ctx: WebContext; target: RevokeTarget | null; onClose: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = useState<RevokePreview>({ status: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target === null) return;
    const controller = new AbortController();
    setPreview({ status: "loading" });
    ctx.api
      .call(permissionsRoutes.revoke, { body: { user: target.user.id, on: target.user.unit, rights: formatRight(target.right) }, signal: controller.signal })
      .then((response) => setPreview({ status: "ready", response }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setPreview({ status: "error", message: errorMessage(error) });
      });
    return () => controller.abort();
  }, [ctx, target]);

  async function revoke(): Promise<void> {
    if (target === null) return;
    setBusy(true);
    try {
      const result = await ctx.api.call(permissionsRoutes.revoke, {
        body: { user: target.user.id, on: target.user.unit, rights: formatRight(target.right), confirm: true },
      });
      refresh(ctx);
      toast.show({ title: `Revoked "${target.label}" from ${result.user}`, body: result.stopsWorking.join(" ") || undefined, tone: "ok" });
      onClose();
    } catch (error) {
      toast.show({ title: "Not revoked", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const ready = preview.status === "ready" ? preview.response : null;
  const others = ready === null ? [] : ready.statement.filter((line) => !ready.stopsWorking.includes(line) && !line.startsWith("Nothing was revoked"));
  return (
    <Dialog
      open={target !== null}
      onClose={busy ? () => {} : onClose}
      title={target === null ? "Revoke a right" : `Revoke "${target.label}" from ${target.user.id}?`}
      description={target === null ? undefined : `On ${target.user.unit}. Nothing changes until you confirm.`}
      tone="warn"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="warn" busy={busy} disabled={ready === null || ready.revoked.length === 0} onClick={() => void revoke()}>
            Revoke
          </Button>
        </>
      }
    >
      {preview.status === "loading" ? <Working what="Working out what stops working…" /> : null}
      {preview.status === "error" ? (
        <Callout tone="danger" title="It cannot be revoked" role="alert">
          {preview.message}
        </Callout>
      ) : null}
      {ready ? (
        <div className={styles.form}>
          <Callout
            tone={ready.stopsWorking.length > 0 ? "warn" : "neutral"}
            title={ready.stopsWorking.length > 0 ? "What stops working" : "Nothing stops working"}
          >
            {ready.stopsWorking.length > 0 ? (
              <ul className={styles.list}>
                {ready.stopsWorking.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
          </Callout>
          {others.length > 0 ? (
            <Statement>
              <ul>
                {others.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Statement>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

type DeletePreview = { status: "loading" } | { status: "ready"; response: DeleteUserResponse } | { status: "error"; message: string };

// Asks the daemon what deleting the user would stop, shows it, and deletes only after that is
// confirmed.
function DeleteDialog({ ctx, target, onClose }: { ctx: WebContext; target: UserView | null; onClose: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = useState<DeletePreview>({ status: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target === null) return;
    const controller = new AbortController();
    setPreview({ status: "loading" });
    ctx.api
      .call(permissionsRoutes.deleteUser, { body: { user: target.id, on: target.unit }, signal: controller.signal })
      .then((response) => setPreview({ status: "ready", response }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setPreview({ status: "error", message: errorMessage(error) });
      });
    return () => controller.abort();
  }, [ctx, target]);

  async function remove(): Promise<void> {
    if (target === null) return;
    setBusy(true);
    try {
      const result = await ctx.api.call(permissionsRoutes.deleteUser, { body: { user: target.id, on: target.unit, confirm: true } });
      refresh(ctx);
      toast.show({ title: result.applied ? `Deleted ${result.user} on ${result.unit}` : `${result.user} was already gone`, tone: "ok" });
      onClose();
    } catch (error) {
      toast.show({ title: "Not deleted", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const ready = preview.status === "ready" ? preview.response : null;
  const others = ready === null ? [] : ready.statement.filter((line) => !ready.stopsWorking.includes(line) && !line.startsWith("Nothing was deleted"));
  return (
    <Dialog
      open={target !== null}
      onClose={busy ? () => {} : onClose}
      title={target === null ? "Delete a user" : `Delete ${target.id}?`}
      description={target === null ? undefined : `On ${target.unit}, with its rights. Nothing changes until you confirm.`}
      tone="danger"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" busy={busy} disabled={ready === null || !ready.existed} onClick={() => void remove()}>
            Delete
          </Button>
        </>
      }
    >
      {preview.status === "loading" ? <Working what="Working out what stops working…" /> : null}
      {preview.status === "error" ? (
        <Callout tone="danger" title="It cannot be deleted" role="alert">
          {preview.message}
        </Callout>
      ) : null}
      {ready ? (
        <div className={styles.form}>
          {ready.stopsWorking.length > 0 ? (
            <Callout tone="danger" title="What stops working">
              <ul className={styles.list}>
                {ready.stopsWorking.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Callout>
          ) : null}
          {others.length > 0 ? (
            <Statement>
              <ul>
                {others.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Statement>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

type AdoptPreview = { status: "loading" } | { status: "ready"; response: AdoptUserResponse } | { status: "error"; message: string };

// Shows the spec change from a preview the daemon computes, and makes it on request.
function AdoptDialog({ ctx, target, onClose }: { ctx: WebContext; target: UserView | null; onClose: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = useState<AdoptPreview>({ status: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target === null) return;
    const controller = new AbortController();
    setPreview({ status: "loading" });
    ctx.api
      .call(permissionsRoutes.adoptUser, { body: { user: target.id, on: target.unit, preview: true }, signal: controller.signal })
      .then((response) => setPreview({ status: "ready", response }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setPreview({ status: "error", message: errorMessage(error) });
      });
    return () => controller.abort();
  }, [ctx, target]);

  async function add(): Promise<void> {
    if (target === null) return;
    setBusy(true);
    try {
      const response = await ctx.api.call(permissionsRoutes.adoptUser, { body: { user: target.id, on: target.unit } });
      refresh(ctx);
      toast.show({
        title: response.changes.length === 0 ? "Already in the spec" : "Added to the spec",
        body: response.plan === null ? response.summary.join(" ") : `New spec revision. Plan “${response.plan.title}” is ${response.plan.state}.`,
        tone: "ok",
      });
      onClose();
    } catch (error) {
      toast.show({ title: "Not added to the spec", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const ready = preview.status === "ready" ? preview.response : null;
  return (
    <Dialog
      open={target !== null}
      onClose={busy ? () => {} : onClose}
      title={target === null ? "Add to spec" : `Add the user "${target.id}" to the spec`}
      description="Writes the user, and the parties its rights name, into the spec's seed, without changing the network."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={ready === null || ready.changes.length === 0} onClick={() => void add()}>
            Add to spec
          </Button>
        </>
      }
    >
      {preview.status === "loading" ? <Working what="Working out the change…" /> : null}
      {preview.status === "error" ? (
        <Callout tone="danger" title="It cannot be added" role="alert">
          {preview.message}
        </Callout>
      ) : null}
      {ready ? (
        <div className={styles.stack}>
          <ul className={styles.list}>
            {ready.summary.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {ready.changes.length > 0 ? <pre className={styles.code}>{JSON.stringify(ready.changes, null, 2)}</pre> : null}
        </div>
      ) : null}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------

function CreateUserDialog({ ctx, open, units, onClose }: { ctx: WebContext; open: boolean; units: UnitUsersView[]; onClose: () => void }) {
  const toast = useToast();
  const formId = useId();
  const [form, setForm] = useState<CreateUserForm>({ id: "", unit: "", rights: "", primaryParty: "" });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = { ...form, unit: form.unit !== "" ? form.unit : (units[0]?.unit ?? "") };
  const checked = checkCreateUserForm(current);
  const problems = touched ? checked.problems : {};
  const selected = units.find((unit) => unit.unit === current.unit);
  const name = partyNamer(selected?.status === "ok" ? selected.parties : []);
  const set = (field: keyof CreateUserForm) => (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value });

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    if (checked.request === null) return;
    setBusy(true);
    try {
      const response = await ctx.api.call(permissionsRoutes.createUser, { body: checked.request });
      refresh(ctx);
      toast.show({ title: response.created ? `Created ${response.user.id}` : `${response.user.id} existed`, body: response.statement.join(" "), tone: "ok" });
      setForm({ ...form, id: "", rights: "", primaryParty: "" });
      setTouched(false);
      onClose();
    } catch (error) {
      toast.show({ title: "User not created", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const aliases = selected?.status === "ok" ? selected.parties.flatMap((party) => (party.alias === null ? [] : [party.alias])) : [];
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Create a user"
      description="On one validator, with any rights."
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
            options={units.map((unit) => ({ value: unit.unit, label: unit.status === "ok" ? unit.unit : `${unit.unit} (unknown)` }))}
          />
        </div>
        <TextField
          label="Rights"
          hint={`Comma-separated, such as actAs:alice, readAs:bob, readAsAnyParty, participantAdmin. Name parties by alias or id.${aliases.length > 0 ? ` Aliases on ${current.unit}: ${aliases.join(", ")}.` : ""}`}
          value={form.rights}
          onChange={set("rights")}
          error={problems.rights ?? (form.rights !== "" ? checked.problems.rights : undefined)}
          placeholder="actAs:alice"
          mono
          spellCheck={false}
        />
        <TextField label="Primary party" hint="Optional. An alias or a party id" value={form.primaryParty} onChange={set("primaryParty")} />
        <Statement>{describeCreation(current, checked.rights, name)}</Statement>
      </form>
    </Dialog>
  );
}
