// What an example brings, section by section: its problems, validators, DARs with their checksums and
// where each came from, apps with their UI files, parties, users, the guide, and the fingerprint.
// The Apps screen shows it with the action that approves it; the Examples screen shows a prepared
// example's, which is read only.

import type { ReactNode } from "react";
import { Badge, Callout, Id, KeyValue, Table } from "@sandtable/ui";
import type { Review, ReviewDar } from "../shared/types.ts";
import { formatBytes, plural, uiSummary } from "./view.ts";
import styles from "./Apps.module.css";

export function ReviewBody({ review, guideNote, children }: { review: Review; guideNote?: ReactNode; children?: ReactNode }) {
  const fingerprint = review.approval.fingerprint;
  return (
    <div className={styles.review}>
      {review.problems.length > 0 ? (
        <Callout tone="danger" title={`${plural(review.problems.length, "problem")} to fix before it can be approved`}>
          <ul className={styles.problems}>
            {review.problems.map((problem) => (
              <li key={`${problem.path}:${problem.message}`}>
                {problem.path === "" ? null : <code>{problem.path}</code>} {problem.message}
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}
      {review.approval.state === "unknown" && review.approval.problem !== null ? (
        <Callout tone="unknown" title="The approval on record cannot be read">
          {review.approval.problem}
        </Callout>
      ) : null}

      <section className={styles.section} aria-label="Validators">
        <h3 className={styles.heading}>Validators</h3>
        <p className={styles.muted}>
          {plural(review.units.length, "unit")}:{" "}
          {review.units.map((unit, index) => (
            <span key={unit.id}>
              {index === 0 ? "" : ", "}
              <code className={styles.inline}>{unit.id}</code>
              {unit.kind === "sv" ? " (super validator)" : ""}
            </span>
          ))}
        </p>
      </section>

      <section className={styles.section} aria-label="DARs">
        <h3 className={styles.heading}>DARs</h3>
        {review.dars.length === 0 ? (
          <p className={styles.muted}>None: the example uploads no Daml code.</p>
        ) : (
          <Table<ReviewDar>
            caption="DARs the seed uploads"
            hideCaption
            dense
            rows={review.dars}
            rowKey={(dar) => dar.path}
            columns={[
              {
                id: "file",
                header: "File",
                minWidth: "10rem",
                cell: (dar) => (
                  <span className={styles.source}>
                    <code className={styles.inline}>{dar.path}</code>
                    {dar.url !== null ? <span className={styles.small}>Downloaded, and checked against the spec's sha256</span> : null}
                  </span>
                ),
              },
              {
                id: "package",
                header: "Main package",
                minWidth: "10rem",
                cell: (dar) =>
                  dar.problem !== null ? (
                    <Badge tone="danger" glyph="cross" size="sm">
                      {dar.sha256 !== null && dar.expectedSha256 !== null && dar.sha256 !== dar.expectedSha256
                        ? "not the sha256 the spec says"
                        : "cannot be read"}
                    </Badge>
                  ) : dar.mainPackage === null ? (
                    <span className={styles.muted}>not named</span>
                  ) : (
                    <span>
                      {dar.mainPackage.name}
                      {dar.mainPackage.version === null ? "" : ` ${dar.mainPackage.version}`}
                    </span>
                  ),
              },
              {
                id: "sha256",
                header: "sha256",
                minWidth: "9rem",
                cell: (dar) =>
                  dar.sha256 === null ? <span className={styles.muted}>unknown</span> : <Id value={dar.sha256} head={8} tail={6} what="the DAR's sha256" />,
              },
              { id: "size", header: "Size", numeric: true, dropWhenNarrow: true, cell: (dar) => (dar.bytes === null ? "" : formatBytes(dar.bytes)) },
              { id: "on", header: "Uploaded to", dropWhenNarrow: true, cell: (dar) => dar.on.join(", ") },
            ]}
          />
        )}
      </section>

      <section className={styles.section} aria-label="Apps in the review">
        <h3 className={styles.heading}>Apps</h3>
        {review.apps.length === 0 ? (
          <p className={styles.muted}>None.</p>
        ) : (
          <ul className={styles.rows}>
            {review.apps.map((app) => (
              <li key={app.id} className={styles.row}>
                <span className={styles.rowName}>{app.title}</span>
                <span className={styles.muted}>
                  {app.archive === null ? (
                    <>
                      UI <code className={styles.inline}>{app.uiDir}</code>
                    </>
                  ) : (
                    <>
                      UI from the archive <code className={styles.inline}>{app.archive.url}</code>
                    </>
                  )}
                  , {uiSummary(app.files, app.bytes, app.links)}. Reaches {app.on.join(", ")}; acts as{" "}
                  {app.users.length === 0 ? "no user" : app.users.join(", ")}.
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className={styles.twoColumns}>
        <section className={styles.section} aria-label="Parties">
          <h3 className={styles.heading}>Parties</h3>
          {review.parties.length === 0 ? (
            <p className={styles.muted}>None.</p>
          ) : (
            <ul className={styles.rows}>
              {review.parties.map((party) => (
                <li key={party.alias} className={styles.pair}>
                  <span className={styles.rowName}>{party.alias}</span>
                  <span className={styles.muted}>on {party.on}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={styles.section} aria-label="Users">
          <h3 className={styles.heading}>Users</h3>
          {review.users.length === 0 ? (
            <p className={styles.muted}>None.</p>
          ) : (
            <ul className={styles.rows}>
              {review.users.map((user) => (
                <li key={`${user.on}/${user.id}`} className={styles.pair}>
                  <code className={styles.inline}>{user.id}</code>
                  <span className={styles.muted}>
                    on {user.on}: {user.rights.length === 0 ? "no rights" : user.rights.join(", ")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className={styles.section} aria-label="Guide and fingerprint">
        <h3 className={styles.heading}>Guide and fingerprint</h3>
        <KeyValue
          layout="columns"
          items={[
            {
              label: "Guide",
              value:
                review.guide === null ? (
                  "none"
                ) : (
                  <span>
                    <code className={styles.inline}>{review.guide.path}</code>
                    {review.guide.url === null ? "" : ", downloaded and checked"}
                    {review.guide.bytes === null ? "" : `, ${formatBytes(review.guide.bytes)}`}.{guideNote === undefined ? null : <> {guideNote}</>}
                  </span>
                ),
            },
            {
              label: "Fingerprint",
              value: fingerprint === null ? "unknown while files cannot be read" : <Id value={fingerprint} head={12} tail={8} what="the fingerprint" />,
            },
          ]}
        />
      </section>
      {children}
    </div>
  );
}
