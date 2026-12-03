// The experiments of phase A0, of milestone B's phase B0, and of milestone M5's phase T1 (PLAN.md
// section 18), as `npm run a0`
// lists, estimates, and runs them.
// E15, the JSON Ledger API behind v5's app gateway, answered on the first run (F21 in
// docs/spike-findings.md) and was removed with the gateway in PLAN.md v6.
// Each runs on the shared qual-a0 network (network.ts) and records its answers as findings
// (../harness/findings.ts). An experiment passes when it answered its questions, whatever the
// answers are.

export interface Download {
  // What is fetched, such as an image reference or a repository URL at a commit.
  what: string;
  // About how much, for the runbook to say before it asks. Null when not known.
  approxMB: number | null;
  // The environment variable that allows it, set to 1. The experiment downloads nothing without it,
  // and `npm run a0` asks the maintainer before setting it. Absent: the download always happens.
  allowedBy?: string;
}

export interface Experiment {
  id: string;
  title: string;
  // The file in e2e/experiments.
  file: string;
  // What PLAN.md says it must find out.
  asks: string;
  // About how long it takes once qual-a0 is up, in minutes, its daemon's start included: what phase
  // A0's first run measured, rounded up (docs/spike-findings.md, "Phase A0, first live run").
  minutes: number;
  // Memory it adds to the network while it runs, in MB: containers it starts beside qual-a0.
  extraMemoryMB: number;
  // What it downloads beyond the stack's images and upstream files.
  downloads: Download[];
  // Environment variables it reads, with what each is for. None is required unless `required`.
  env: { name: string; meaning: string; required: boolean }[];
}

export const EXPERIMENTS: readonly Experiment[] = [
  {
    id: "E16",
    title: "Containers reaching loopback ports through host.docker.internal",
    file: "e16-host-ports.qual.ts",
    asks: "Containers reach ports published on 127.0.0.1 through host.docker.internal",
    // Measured: 8 s.
    minutes: 1,
    // Four probe containers, one at a time, 64 MB each, from the stack's canton image.
    extraMemoryMB: 64,
    downloads: [],
    env: [],
  },
  {
    id: "E17",
    title: "Wallets and Canton Coin per validator",
    file: "e17-wallet.qual.ts",
    asks: "A wallet UI and wallet API per generated validator, and funding parties with Canton Coin",
    // Measured: 15 s.
    minutes: 1,
    // One throwaway wallet-web-ui container (128 MB limit, about 20 MB used), only when the stack's image is local.
    extraMemoryMB: 30,
    downloads: [],
    env: [],
  },
  {
    id: "E18",
    title: "PQS on a shared-layout participant",
    file: "e18-pqs.qual.ts",
    asks: "PQS on a shared-layout participant: image, license, token auth",
    // Measured: 19 s without running PQS. Running it adds its Postgres's start and PQS's own, then
    // the ingest, each waited for up to a few minutes; a guess until a run has done it.
    minutes: 4,
    // PQS (1024 MB limit, 512 MB heap) and its Postgres (256 MB limit), both throwaway.
    extraMemoryMB: 1300,
    downloads: [
      {
        what: "Digital Asset's PQS image, europe-docker.pkg.dev/da-images/public/docker/participant-query-store at the stack's Canton version, when it is not on this machine",
        approxMB: 305,
        allowedBy: "SANDTABLE_QUAL_PQS_PULL",
      },
    ],
    env: [
      {
        name: "SANDTABLE_QUAL_PQS_PULL",
        meaning: "1 lets E18 pull the PQS image when it is not local. Without it E18 cannot run PQS and leaves ingest and license unanswered",
        required: false,
      },
      { name: "SANDTABLE_QUAL_PQS_IMAGE", meaning: "Another PQS image reference to try instead of the one for the stack's Canton version", required: false },
      {
        name: "SANDTABLE_QUAL_PQS_VIA",
        meaning: "host makes PQS reach bank-a through host.docker.internal instead of joining qual-a0's Docker network",
        required: false,
      },
    ],
  },
  {
    id: "E19",
    title: "What CN Quickstart's licensing app needs",
    file: "e19-licensing.qual.ts",
    asks: "What CN Quickstart's licensing app needs in shared-secret mode",
    // Measured: 10 s.
    minutes: 1,
    extraMemoryMB: 0,
    downloads: [],
    env: [
      {
        name: "SANDTABLE_QUAL_QUICKSTART",
        meaning: "A local checkout of CN Quickstart to confirm E19's table against. Its path is never written into a finding",
        required: false,
      },
    ],
  },
  {
    id: "E20",
    title: "Reading command completions, and with which rights",
    file: "e20-completions.qual.ts",
    asks: "Reading command completions, and with which rights",
    // Measured: 41 s.
    minutes: 1,
    extraMemoryMB: 0,
    downloads: [],
    env: [],
  },
  {
    id: "E21",
    title: "A party hosted on three participants with different permissions (milestone B)",
    file: "e21-hosting.qual.ts",
    asks: "Whose signatures multi-hosting takes, what a host without the package does, and what a threshold above 1 allows",
    // Not run yet: three hosting changes waited on, two uploads, a few submissions.
    minutes: 3,
    extraMemoryMB: 0,
    downloads: [],
    env: [],
  },
  {
    id: "E22",
    title: "A decentralized namespace and a party in it (milestone B)",
    file: "e22-namespace.qual.ts",
    asks: "Whether participants' own namespaces define a decentralized namespace, and a party in it that confirms with two of three hosts",
    // Not run yet: a definition and two hosting changes waited on, and four submissions.
    minutes: 3,
    extraMemoryMB: 0,
    downloads: [],
    env: [],
  },
  {
    id: "E23",
    title: "A transaction's envelopes, views, and recipients, and members' traffic (milestone M5)",
    file: "e23-traffic.qual.ts",
    asks: "Which envelopes carry views, what the others are, whether they add up to the paid cost, and how members' traffic moves",
    // Not run yet: one hosting change waited on, three submissions, and the sequencer and mediator read.
    minutes: 3,
    extraMemoryMB: 0,
    downloads: [],
    env: [],
  },
];
