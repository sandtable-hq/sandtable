// Upload a DAR to chosen validators and see its packages and vetting. List the DARs Sandtable
// knows, where each one is, and whether the spec has it.

import { useId, useState, type FormEvent } from "react";
import type { QueryResult, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  Card,
  CheckboxField,
  Dialog,
  EmptyState,
  FileDrop,
  IconButton,
  Id,
  KeyValue,
  Statement,
  Table,
  useToast,
  type Column,
} from "@sandtable/ui";
import { bytesToBase64, formatBytes } from "../shared/bytes.ts";
import { deployRoutes } from "../shared/routes.ts";
import { MAX_DAR_BYTES, type DarRow, type DarListResponse, type UploadDarResponse } from "../shared/types.ts";
import {
  darAdoptTargets,
  darCell,
  darFileProblem,
  describeMainPackage,
  describeUpload,
  mainPackageNote,
  uploadOutcomeLine,
  type UnitChoice,
} from "../shared/view.ts";
import { AdoptDialog, QUERY_KEYS, StaleCallout, UnknownCallout, errorMessage, glyphFor, type AdoptTarget } from "./common.tsx";
import styles from "./Deploy.module.css";

interface DarsTabProps {
  ctx: WebContext;
  validators: UnitChoice[];
  dars: QueryResult<DarListResponse>;
  // The upload dialog, opened from the page header.
  uploading: boolean;
  onUpload: (open: boolean) => void;
}

export function DarsTab({ ctx, validators, dars, uploading, onUpload }: DarsTabProps) {
  const [adopting, setAdopting] = useState<AdoptTarget | null>(null);
  const [result, setResult] = useState<UploadDarResponse | null>(null);

  const columns: Column<DarRow>[] = [
    {
      id: "dar",
      header: "DAR",
      minWidth: "13rem",
      cell: (row) => (
        <span className={styles.cellStack}>
          <span className={styles.cellTitle}>{row.fileName}</span>
          {row.sha256 === null ? (
            <span className={styles.cellNote} title="The file could not be read">
              checksum unknown
            </span>
          ) : (
            <span className={styles.inline}>
              <span className={styles.cellNote}>sha256</span>
              <Id value={row.sha256} head={8} tail={6} what="the checksum" />
            </span>
          )}
        </span>
      ),
    },
    {
      id: "main",
      header: "Main package",
      width: "12rem",
      minWidth: "9.5rem",
      cell: (row) =>
        row.mainPackage === null ? (
          <span className={styles.muted}>not known</span>
        ) : (
          <span className={styles.cellStack}>
            <Id value={row.mainPackage.packageId} head={8} tail={6} what="the main package id" />
            <span className={styles.cellNote}>{mainPackageNote(row.mainPackage)}</span>
          </span>
        ),
    },
    ...(dars.data?.validators ?? []).map((unit): Column<DarRow> => ({
      id: `unit-${unit}`,
      header: unit,
      width: "8.5rem",
      cell: (row) => {
        const cell = row.units.find((candidate) => candidate.unit === unit);
        if (!cell) return null;
        const view = darCell(cell);
        return (
          <span className={styles.cellStack} title={view.title}>
            <Badge tone={view.tone} glyph={view.glyph} size="sm">
              {view.node}
            </Badge>
            <span className={styles.cellNote}>{view.spec}</span>
          </span>
        );
      },
    })),
    {
      id: "spec",
      header: "Spec",
      minWidth: "11.5rem",
      cell: (row) => {
        const targets = darAdoptTargets(row);
        return (
          <span className={styles.cellStack}>
            {row.specEntries.map((entry) => (
              <span key={entry.path} className={styles.inline} title={`In the spec at ${entry.path}, on ${entry.on.join(", ")}`}>
                <Id value={entry.path} head={7} tail={16} what="the path in the spec" />
              </span>
            ))}
            {targets.length > 0 && row.sha256 !== null ? (
              <Button
                size="sm"
                variant="ghost"
                icon="plus"
                aria-label={`Add ${row.fileName} to the spec on ${targets.join(", ")}`}
                title={`On ${targets.join(", ")}`}
                onClick={() => setAdopting({ kind: "dar", id: row.sha256 ?? "", on: targets, label: row.fileName })}
              >
                Add to spec
              </Button>
            ) : row.specEntries.length === 0 ? (
              <span className={styles.muted}>not in spec</span>
            ) : null}
          </span>
        );
      },
    },
  ];

  const loading = dars.data === undefined && dars.status !== "error";
  return (
    <div className={styles.stack}>
      {result ? <UploadResult result={result} onAdopt={setAdopting} onDismiss={() => setResult(null)} /> : null}
      <StaleCallout query={dars} />
      {dars.data && dars.data.notes.length > 0 ? (
        <Callout tone="unknown" title="Some of this is incomplete" role="status">
          <ul className={styles.list}>
            {dars.data.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Callout>
      ) : null}
      {dars.data === undefined && dars.status === "error" ? (
        <UnknownCallout title="DARs unknown" reason={errorMessage(dars.error)} onRetry={dars.refetch} />
      ) : (
        <Card title="DARs" description="Every DAR Sandtable stored or the spec names, and whether each validator has it." flush>
          <Table
            caption="DARs Sandtable knows, and where each one is"
            hideCaption
            columns={columns}
            rows={dars.data?.dars ?? []}
            rowKey={(row) => row.key}
            loading={loading}
            empty={
              <EmptyState
                compact
                icon="deploy"
                title="No DARs yet"
                description="None was uploaded through Sandtable, and the spec names none."
                actions={
                  <Button size="sm" icon="plus" onClick={() => onUpload(true)}>
                    Upload DAR
                  </Button>
                }
              />
            }
          />
        </Card>
      )}
      <UploadDialog
        ctx={ctx}
        open={uploading}
        validators={validators}
        onClose={() => onUpload(false)}
        onUploaded={(uploaded) => {
          setResult(uploaded);
          onUpload(false);
        }}
      />
      <AdoptDialog ctx={ctx} target={adopting} onClose={() => setAdopting(null)} />
    </div>
  );
}

interface UploadDialogProps {
  ctx: WebContext;
  open: boolean;
  validators: UnitChoice[];
  onClose: () => void;
  onUploaded: (result: UploadDarResponse) => void;
}

function UploadDialog({ ctx, open, validators, onClose, onUploaded }: UploadDialogProps) {
  const toast = useToast();
  const formId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [vet, setVet] = useState(true);
  const [busy, setBusy] = useState(false);
  // Every validator is chosen until the developer changes the choice.
  const units = chosen ?? validators.map((unit) => unit.id);
  const fileProblem = file === null ? null : darFileProblem(file.name, file.size);

  async function upload(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (file === null || fileProblem !== null || units.length === 0) return;
    setBusy(true);
    try {
      const base64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
      const result = await ctx.api.call(deployRoutes.uploadDar, { body: { on: units, content: { fileName: file.name, base64 }, vetAllPackages: vet } });
      onUploaded(result);
      setFile(null);
      ctx.cache.invalidate(QUERY_KEYS.dars);
      ctx.cache.invalidate("deploy/packages/");
      const failed = result.units.filter((unit) => unit.outcome === "failed").length;
      toast.show(
        failed === 0
          ? { title: `Uploaded ${file.name}`, tone: "ok" }
          : { title: `${file.name} failed on ${failed} of ${result.units.length} validators`, body: "The result lists why.", tone: "warn" },
      );
    } catch (error) {
      toast.show({ title: "Upload refused", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Upload a DAR"
      description="Sends it to the validators you choose and vets its packages, unless you turn vetting off. Nothing is interrupted."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" icon="plus" busy={busy} disabled={file === null || fileProblem !== null || units.length === 0}>
            Upload
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={(event) => void upload(event)}>
        <FileDrop
          label="DAR file"
          accept=".dar"
          icon="deploy"
          file={file}
          onFile={setFile}
          prompt="Choose a DAR file, or drop it here"
          hint={file === null ? `A .dar of up to ${formatBytes(MAX_DAR_BYTES)}` : `${formatBytes(file.size)}. Choose or drop another to replace it.`}
          error={fileProblem}
        />
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Validators</legend>
          {validators.length === 0 ? <p className={styles.muted}>No validator is known yet.</p> : null}
          <div className={styles.checks}>
            {validators.map((unit) => (
              <CheckboxField
                key={unit.id}
                label={unit.label}
                checked={units.includes(unit.id)}
                onChange={(event) => setChosen(event.target.checked ? [...units, unit.id] : units.filter((id) => id !== unit.id))}
              />
            ))}
          </div>
        </fieldset>
        <CheckboxField
          label="Vet every package"
          hint="Without vetting, the packages are on the node but no transaction may use them."
          checked={vet}
          onChange={(event) => setVet(event.target.checked)}
        />
        {file !== null ? <Statement>{describeUpload(file.name, file.size, units, vet)}</Statement> : null}
      </form>
    </Dialog>
  );
}

function UploadResult({ result, onAdopt, onDismiss }: { result: UploadDarResponse; onAdopt: (target: AdoptTarget) => void; onDismiss: () => void }) {
  const notInSpec = result.dar.uploadedTo.filter((unit) => !result.inSpecOn.includes(unit));
  const spec =
    notInSpec.length > 0 ? (
      <span className={styles.inline}>
        <Badge tone="attention" size="sm">
          not in spec on {notInSpec.join(", ")}
        </Badge>
        <Button size="sm" icon="plus" onClick={() => onAdopt({ kind: "dar", id: result.dar.sha256, on: notInSpec, label: result.dar.fileName })}>
          Add to spec
        </Button>
      </span>
    ) : result.inSpecOn.length > 0 ? (
      <Badge tone="ok" size="sm">
        in spec on {result.inSpecOn.join(", ")}
      </Badge>
    ) : (
      <span className={styles.muted}>not uploaded anywhere</span>
    );
  return (
    <Card
      title={`Uploaded ${result.dar.fileName}`}
      description="What each validator answered."
      actions={<IconButton icon="x" size="sm" label="Dismiss the upload result" onClick={onDismiss} />}
    >
      <div className={styles.columns}>
        <ul className={styles.outcomes}>
          {result.units.map((unit) => {
            const line = uploadOutcomeLine(unit);
            return (
              <li key={unit.unit} className={styles.outcome}>
                <span className={styles.outcomeHead}>
                  <span className={styles.outcomeUnit}>{unit.unit}</span>
                  <Badge tone={line.tone} glyph={glyphFor(line.tone)} size="sm">
                    {line.word}
                  </Badge>
                </span>
                <p className={styles.outcomeDetail}>{line.detail}</p>
                {unit.outcome === "uploaded" && unit.added !== null && unit.added.length > 0 ? (
                  <ul className={styles.packages}>
                    {unit.added.map((ref) => (
                      <li key={ref.packageId}>
                        <span>
                          {ref.name ?? "unnamed"} {ref.version ?? ""}
                        </span>
                        <Id value={ref.packageId} head={8} tail={6} what="the package id" />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
        <KeyValue
          items={[
            { label: "sha256", value: <Id value={result.dar.sha256} head={12} tail={8} what="the checksum" /> },
            { label: "Main package", value: describeMainPackage(result.dar.mainPackage) },
            { label: "Stored at", value: <Id value={result.dar.storedPath} head={22} tail={10} what="the stored path" /> },
            { label: "Spec", value: spec },
          ]}
        />
      </div>
    </Card>
  );
}
