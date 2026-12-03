// Allocate parties, and list each validator's local parties with whether the spec has them.

import { useId, useState, type FormEvent } from "react";
import type { QueryResult, WebContext } from "@sandtable/model";
import { Button, Callout, Card, Dialog, EmptyState, SelectField, Statement, Table, TextField, useToast, type Column } from "@sandtable/ui";
import { deployRoutes } from "../shared/routes.ts";
import type { AllocatePartyResponse, PartyListResponse, PartyRow, UnitParties } from "../shared/types.ts";
import { aliasProblem, allocationRequest, describeAllocation, joinNames, type UnitChoice } from "../shared/view.ts";
import { AdoptDialog, LoadingCards, PartyId, QUERY_KEYS, SpecMark, StaleCallout, UnknownCallout, errorMessage, type AdoptTarget } from "./common.tsx";
import styles from "./Deploy.module.css";

interface PartiesTabProps {
  ctx: WebContext;
  validators: UnitChoice[];
  parties: QueryResult<PartyListResponse>;
  // The allocate dialog, opened from the page header.
  allocating: boolean;
  onAllocate: (open: boolean) => void;
}

export function PartiesTab({ ctx, validators, parties, allocating, onAllocate }: PartiesTabProps) {
  const [adopting, setAdopting] = useState<AdoptTarget | null>(null);

  return (
    <div className={styles.stack}>
      <StaleCallout query={parties} />
      {parties.data ? (
        parties.data.units.map((unit) => <UnitPartiesCard key={unit.unit} unit={unit} onAdopt={setAdopting} onAllocate={() => onAllocate(true)} />)
      ) : parties.status === "error" ? (
        <UnknownCallout title="Parties unknown" reason={errorMessage(parties.error)} onRetry={parties.refetch} />
      ) : (
        <LoadingCards what="parties" />
      )}
      <AllocateDialog ctx={ctx} open={allocating} validators={validators} onClose={() => onAllocate(false)} />
      <AdoptDialog ctx={ctx} target={adopting} onClose={() => setAdopting(null)} />
    </div>
  );
}

function UnitPartiesCard({ unit, onAdopt, onAllocate }: { unit: UnitParties; onAdopt: (target: AdoptTarget) => void; onAllocate: () => void }) {
  if (unit.status === "unknown") return <UnknownCallout title={`Parties on ${unit.unit} unknown`} reason={unit.reason} />;
  const columns: Column<PartyRow>[] = [
    { id: "alias", header: "Alias", width: "24%", cell: (row) => row.alias ?? <span className={styles.muted}>none</span> },
    { id: "party", header: "Party id", cell: (row) => <PartyId id={row.id} /> },
    {
      id: "spec",
      header: "Spec",
      width: "16rem",
      cell: (row) => (
        <SpecMark
          inSpec={row.inSpec}
          adoptable={row.adoptable}
          reason={row.notAdoptable}
          onAdd={() => onAdopt({ kind: "party", id: row.id, on: [row.unit], label: `the party "${row.alias ?? row.hint}"` })}
        />
      ),
    },
  ];
  return (
    <Card title={`Parties on ${unit.unit}`} flush>
      {unit.missing.length > 0 ? (
        <div className={styles.cardNote}>
          <Callout tone="warn" title={`${joinNames(unit.missing)} ${unit.missing.length === 1 ? "is" : "are"} in the spec but not on ${unit.unit} yet`}>
            Applying the spec allocates {unit.missing.length === 1 ? "it" : "them"}.
          </Callout>
        </div>
      ) : null}
      <Table
        caption={`Local parties of ${unit.unit}`}
        hideCaption
        columns={columns}
        rows={unit.parties}
        rowKey={(row) => row.id}
        empty={
          <EmptyState
            compact
            icon="permissions"
            title="No local parties"
            description={`${unit.unit} hosts no party yet.`}
            actions={
              <Button size="sm" icon="plus" onClick={onAllocate}>
                Allocate party
              </Button>
            }
          />
        }
      />
    </Card>
  );
}

function AllocateDialog({ ctx, open, validators, onClose }: { ctx: WebContext; open: boolean; validators: UnitChoice[]; onClose: () => void }) {
  const toast = useToast();
  const formId = useId();
  const [alias, setAlias] = useState("");
  const [unit, setUnit] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AllocatePartyResponse | null>(null);
  const chosen = unit !== "" ? unit : (validators[0]?.id ?? "");
  const problem = touched ? aliasProblem(alias) : null;
  const request = allocationRequest(alias, chosen);

  async function allocate(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    if (request === null) return;
    setBusy(true);
    try {
      const response = await ctx.api.call(deployRoutes.allocateParty, { body: request });
      setResult(response);
      ctx.cache.invalidate(QUERY_KEYS.parties);
      ctx.cache.invalidate(QUERY_KEYS.users);
      toast.show({ title: response.created ? `Allocated ${response.party.alias ?? response.party.id}` : "Party already there", tone: "ok" });
    } catch (error) {
      toast.show({ title: "Party not allocated", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    setResult(null);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : close}
      title="Allocate a party"
      description="On one validator, with the alias as its hint."
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            {result === null ? "Cancel" : "Close"}
          </Button>
          <Button type="submit" form={formId} variant="primary" icon="plus" busy={busy} disabled={chosen === ""}>
            Allocate
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={(event) => void allocate(event)}>
        <div className={styles.pair}>
          <TextField
            label="Alias"
            value={alias}
            onChange={(event) => setAlias(event.target.value)}
            onBlur={() => setTouched(true)}
            error={problem}
            placeholder="alice"
          />
          <SelectField
            label="Validator"
            value={chosen}
            onChange={(event) => setUnit(event.target.value)}
            options={validators.map((choice) => ({ value: choice.id, label: choice.label }))}
          />
        </div>
        <Statement>{describeAllocation(alias, chosen)}</Statement>
        {result ? (
          <Callout tone="ok" title={result.created ? `Allocated on ${result.party.unit}` : `Found on ${result.party.unit}`} role="status">
            <div className={styles.stackTight}>
              <PartyId id={result.party.id} />
              {result.grantedActAsTo ? <p className={styles.reason}>{result.grantedActAsTo} may now act as it.</p> : null}
              {result.notes.length > 0 ? (
                <ul className={styles.list}>
                  {result.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </Callout>
        ) : null}
      </form>
    </Dialog>
  );
}
