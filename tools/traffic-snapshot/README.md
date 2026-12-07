# tools/traffic-snapshot

Refreshes a public Splice network's dated traffic snapshot, `stacks/networks/<network>.json`, from one of its Scans (PLAN.md section 17, "Keeping it current"; milestone M5, phase T2).

```sh
npm run traffic:snapshot -- --scan <url> [--network mainnet] [--dry-run]
npm run traffic:snapshot -- --dso <url> [--network mainnet] [--dry-run]
```

- `--scan` is a Scan of the network, with or without `/api/scan`. The tool makes one request, `GET <url>/api/scan/v1/dso`, through `readScanTraffic` in `packages/canton-client`.
- `--dso` is a page that answers the same response as a Scan's `/v1/dso`, read as written, through `readDsoTraffic`. It is for a network whose Scans answer only allowlisted addresses, as MainNet's do. The Global Synchronizer Foundation republishes MainNet's at `https://docs.global.canton.network.sync.global/dso`.
- Give one of the two. The file's `source` is the URL read.
- The fees are the ones in effect now: the latest entry of AmuletRules' schedule whose time has passed, else its initial value. Scan's own description of the endpoint says not to take the initial value as current.
- The prices are the latest open mining round's: the coin price, and the round's traffic price when it sets one.
- What Scan does not publish (the base event cost, free confirmation responses, the protocol version) is kept from the file when there is one, so a value entered by hand stays, and otherwise set to what Splice's SV app sets, marked as assumed.
- It prints each value that changed, and writes the file unless `--dry-run`. Nothing is written when the read fails.
- The snapshot itself is built by `snapshotFrom` in `features/traffic/shared/snapshot.ts`, which Sandtable's own refresh (`sandtable traffic refresh`, and **Refresh prices** on the Traffic screen) uses too. That refresh writes to the person's Sandtable home instead of this file.

Review the change and commit it with its source, like any other.

## Tests

```sh
node --test tools/traffic-snapshot/src/*.test.ts
```

They cover the snapshot a read makes, the list of changes, the command line, and that every file in `stacks/networks/` parses and is named after its network. Nothing calls a Scan: `packages/canton-client/src/splice/scan-dso.test.ts` covers the read with a response built from Scan's OpenAPI.
