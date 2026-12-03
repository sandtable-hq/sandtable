// Daml values, decoded by shared/values.ts, drawn plainly: records as labeled fields, lists as
// items, parties by alias, contract ids as links to their contract page, numbers without trailing
// zeros, times in local time with the exact value in the tooltip. Whether the value was decoded
// with the DAR's types or shown as the node returned it is said under it.

import { useState } from "react";
import { Badge, Button, Icon } from "@sandtable/ui";
import type { WebContext } from "@sandtable/model";
import { formatJson, ledgerKeys, ledgerRoutes, type Decoded, type ShownValue, type TemplateTypesResponse } from "../shared/index.ts";
import { ContractLink, errorMessage, formatTime, PartyName } from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

export function ValueView({ value, unit, depth = 0 }: { value: ShownValue; unit: string; depth?: number }) {
  switch (value.kind) {
    case "unit":
      return <span className={styles.muted}>()</span>;
    case "bool":
      return <span className={styles.valueMono}>{value.value ? "true" : "false"}</span>;
    case "number":
      return (
        <span className={styles.valueMono} title={value.exact === value.text ? undefined : value.exact}>
          {value.text}
        </span>
      );
    case "text":
      return value.text === "" ? <span className={styles.muted}>empty text</span> : <span className={styles.valueText}>{value.text}</span>;
    case "party":
      return <PartyName id={value.id} />;
    case "contract":
      return <ContractLink unit={unit} contractId={value.id} templateId={value.templateId} />;
    case "time":
      return <span title={value.iso}>{formatTime(value.iso)}</span>;
    case "date":
      return <span className={styles.valueMono}>{value.iso}</span>;
    case "none":
      return <span className={styles.muted}>none</span>;
    case "some":
      return (
        <span className={styles.inline}>
          <span className={styles.muted}>some</span>
          <ValueView value={value.value} unit={unit} depth={depth + 1} />
        </span>
      );
    case "enum":
      return <span className={styles.valueMono}>{value.constructor}</span>;
    case "variant":
      return (
        <span className={styles.variant}>
          <span className={styles.valueMono}>{value.constructor}</span>
          {value.value.kind === "unit" ? null : <ValueView value={value.value} unit={unit} depth={depth + 1} />}
        </span>
      );
    case "list":
      if (value.items.length === 0) return <span className={styles.muted}>empty list</span>;
      return (
        <ol className={styles.valueList}>
          {value.items.map((item, i) => (
            <li key={i}>
              <ValueView value={item} unit={unit} depth={depth + 1} />
            </li>
          ))}
        </ol>
      );
    case "map":
      if (value.entries.length === 0) return <span className={styles.muted}>empty map</span>;
      return (
        <dl className={styles.fields}>
          {value.entries.map((entry, i) => (
            <div key={i} className={styles.field}>
              <dt>
                <ValueView value={entry.key} unit={unit} depth={depth + 1} />
              </dt>
              <dd>
                <ValueView value={entry.value} unit={unit} depth={depth + 1} />
              </dd>
            </div>
          ))}
        </dl>
      );
    case "record":
      if (value.fields.length === 0) return <span className={styles.muted}>{value.type ?? "{}"}</span>;
      return (
        <dl className={styles.fields}>
          {value.fields.map((field) => (
            <div key={field.name} className={styles.field}>
              <dt>{field.name}</dt>
              <dd>
                <ValueView value={field.value} unit={unit} depth={depth + 1} />
              </dd>
            </div>
          ))}
        </dl>
      );
    case "json":
      return (
        <span className={styles.jsonValue} title={value.note}>
          <code>{formatJson(value.value)}</code>
        </span>
      );
  }
}

// A decoded value with what it rests on, and the JSON the node returned one click away.
export function DecodedView({ decoded, raw, unit, source }: { decoded: Decoded; raw: unknown; unit: string; source?: string | null }) {
  const [showJson, setShowJson] = useState(false);
  return (
    <div className={styles.decoded}>
      {showJson ? <pre className={styles.json}>{formatJson(raw)}</pre> : <ValueView value={decoded.value} unit={unit} />}
      <div className={styles.decodedNote}>
        {decoded.typed ? (
          <Badge tone="ok" size="sm" title={source ? `Read from ${source}` : undefined}>
            typed
          </Badge>
        ) : (
          <Badge
            tone="neutral"
            size="sm"
            title="Kinds come from the values themselves. A known party id shows as a party, and a contract id is recognized by its form."
          >
            as returned
          </Badge>
        )}
        <span className={styles.footerText}>
          {decoded.typed ? `Decoded with the DAR's types${source ? ` from ${source}` : ""}.` : `As the node returned it. ${decoded.notes[0] ?? ""}`}
        </span>
        <Button size="sm" variant="ghost" onClick={() => setShowJson(!showJson)}>
          {showJson ? "Show fields" : "Show JSON"}
        </Button>
      </div>
      {decoded.typed && decoded.notes.length > 0 ? (
        <p className={styles.hidden}>
          <Icon name="info" size={14} />
          {decoded.notes.join(" ")}
        </p>
      ) : null}
    </div>
  );
}

// The types of several templates, read once each. A failed read is "unknown" for that template.
export function useTemplateTypes(ctx: WebContext, templateIds: readonly string[]): Map<string, TemplateTypesResponse> | undefined {
  const ids = [...new Set(templateIds)].sort();
  const query = ctx.useQuery(
    ledgerKeys.templateTypes(ids.join(" ")),
    async (signal) => {
      const answers = await Promise.all(
        ids.map(async (templateId): Promise<TemplateTypesResponse> => {
          try {
            return await ctx.api.call(ledgerRoutes.templateTypes, { params: { templateId }, signal });
          } catch (error) {
            if (signal.aborted) throw error;
            return { status: "unknown", templateId, reason: errorMessage(error) };
          }
        }),
      );
      return answers;
    },
    { enabled: ids.length > 0 },
  );
  if (ids.length === 0) return new Map();
  return query.data ? new Map(query.data.map((answer) => [answer.templateId, answer])) : undefined;
}
