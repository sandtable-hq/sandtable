# Deploy

The Deploy screen puts code and data on the running network: upload DARs, allocate parties, create users, submit commands, and rebuild your Daml as you edit it. What you make here is not written into the spec. It shows as "not in spec", with an **Add to spec** action.

It has five tabs: **DARs**, **Parties**, **Users**, **Submit**, and **Watch**. On the first three, the header's main button opens the tab's form in a dialog: **Upload DAR**, **Allocate party**, or **Create user**. Every form says what it changes above its button, before it runs.

## DARs

Every DAR Sandtable stored or the spec names, with one column per validator: whether the node has it, and whether the spec lists it there. A validator that cannot be read is shown as unknown, never as one without the DAR.

**Upload DAR** takes a file, dropped or chosen, and the validators to upload it to. Packages are vetted by default; clear **Vet every package** to upload without vetting. The result shows the DAR's checksum, its main package, the packages each node added, and how many each participant has vetted on each synchronizer.

- Uploading changes nothing else: it adds packages, interrupts nothing, and leaves the spec as it is.
- Uploading the same DAR again is safe.
- The browser sends the DAR to the daemon, up to 32 MB. The daemon keeps a copy under `.sandtable/<network>/dars/`, by checksum.
- The main package is worked out from what the nodes list after the upload: a package whose name and version match the file name, as `dpm` names its output, or else the one package the upload added. When neither applies, the main package is shown as unknown.

## Parties

Each validator's local parties, with their aliases and ids, and whether each is in the spec. A validator's own operator party cannot be added to the spec.

**Allocate party** takes an alias and a validator. The alias becomes the party's hint, and Sandtable's admin user, `ledger-api-user`, is allowed to act as the party, so the Submit tab can submit as it. Allocating the same alias again finds the existing party.

## Users

Each validator's users, with their rights. **Create user** creates a user with act-as and read-as rights, or grants the missing ones to a user that exists. For every kind of right, and for revoking, use the [Permissions screen](permissions.md).

## Submit

Submit one command through a validator, and see the transaction it made.

- **Command**: Create, or Exercise a choice on a contract.
- **Template**: choose a validator to list its packages, with yours first and the Daml system packages last. When Sandtable holds the package's DAR, pick a template, interface, and choice from it. Otherwise type the template id, `#<package name>:<Module>:<Template>`.
- **Arguments**: when Sandtable has the DAR, a form generated from the template's or choice's types, with the JSON editor one switch away. Otherwise JSON, checked as you type, in the JSON Ledger API's encoding of Daml values.
- **Submitted as**: act-as and read-as parties, by alias or id, with the known parties suggested. The user whose token signs it, `ledger-api-user` by default. The command id.

The outcome is the transaction, or the node's rejection with its code and message. A created contract has a button that fills the form to exercise a choice on it.

> **Warning** A committed transaction cannot be undone.

If the node cannot be reached, the outcome is uncertain. The command id is kept, so sending again with the same id returns the earlier outcome instead of submitting twice.

### Forms from DAR types

The forms are built from DARs Sandtable already has: those it stored and those the spec names. Nothing is asked of a node. Reading a DAR needs the Daml-LF protos from the stack's Canton image, which the daemon copies on first use. Until it has them, or when a DAR's file cannot be read or no longer matches its checksum, the form falls back to typed ids and JSON, and says why.

| Daml | JSON |
| --- | --- |
| `()` | `{}` |
| `Bool` | `true` or `false` |
| `Int` | A string, within 64 bits |
| `Numeric n`, `Decimal` | A string, with at most `n` decimal places |
| `Text`, `Party`, `ContractId` | A string. Party ids are written in full: aliases are not resolved inside arguments |
| `Time` | `"2023-04-06T04:30:23.123456Z"`, in UTC |
| `Date` | `"2023-04-06"` |
| Record | An object with every field. An empty `Optional` field is `null` |
| Variant | `{ "tag": constructor, "value": argument }` |
| Enum | The constructor's name |
| `[a]` | An array |
| `Optional a` | `null` or the value. `Optional (Optional a)`: `[]` for `Some None`, `[x]` for `Some (Some x)` |
| `TextMap a` | An object |
| `Map k v` | An array of `[key, value]` pairs |

## Watch

Watch mode rebuilds a seed DAR from its Daml sources whenever you save one, and uploads it, so you edit Daml in your own editor and see it on the network.

- **What it watches.** Each DAR in the spec's `seed.dars`, and the Daml project it is built from: the nearest folder at or above the DAR, inside the spec's folder, whose `daml.yaml` names the same package as the DAR. The spec needs no new field. A DAR built elsewhere, such as a dependency, shows as **no project** and is left alone.
- **What counts as a change.** `daml.yaml`, and the `.daml` files in the folder its `source` names. dpm's `.daml/` folder, the DAR itself, hidden and editor files, and a Daml project inside the project, such as a test package, are ignored. Changes within a moment of each other make one build.
- **A build.** Sandtable runs your `dpm build` in the project's folder, the one on the daemon's `PATH`, or else `~/.dpm/bin/dpm`. When it works, the new DAR replaces the file the spec names, so the spec stays as it is, and is uploaded and vetted on the validators the seed entry names, the same way **Upload DAR** does. A build that fails uploads nothing, and the DAR on disk stays as it was. One build runs at a time; a change during a build makes one more.
- **Turn on watch mode** says what will run before it starts. Only your own session can turn it on, build, or change `daml.yaml`, because it runs a build tool on your machine: an agent can read what it does, never start it. It is off again when Sandtable stops.
- **Build now** builds every watched project without waiting for a change.

**Last builds** keeps the last 20: what started each, when, how long it took, the new main package with a link to who vetted it on the Topology screen, and what each validator answered. A failed build shows dpm's output.

### A changed package needs a new version

A participant never replaces a package it has with a different one of the same name and version: the upload is refused. Watch mode says so beside the build, from the node's error code, and offers **Use version 0.1.1**, the next patch version in `daml.yaml`. It never changes the version by itself. The button shows exactly what it writes, then watch mode sees `daml.yaml` change, builds, and uploads the new version. The DAR keeps its file name, so the spec still names it.

> **Note** Which error code the stack's participant answers with, `KNOWN_DAR_VERSION` or `KNOWN_PACKAGE_VERSION`, and whether a refused upload leaves anything behind, is still to be checked against a live network, with the qualification scenario `e2e/deploy/watch.qual.ts`. A new version that is not a valid upgrade of the one already there (`NOT_VALID_UPGRADE_PACKAGE`) is refused too, and a new version does not help: keep the templates and choices compatible, or give the package a new name.

## The app filter

With the [app filter](opening.md#filtering-by-app) on, each tab keeps what the selected apps keep:

- **DARs**: the apps' validators as columns, and the DARs their app specs declare or their validators hold.
- **Parties** and **Users**: the apps' validators, with the parties and users on them.
- **Upload DAR**, **Allocate party**, **Create user**, and **Submit** offer the apps' validators.

**Watch** follows your Daml project, and is not filtered.

## Adding to the spec

**Add to spec** on a party, user, or DAR shows the exact changes to `sandtable.json` before it writes them, then makes a plan for the new revision. A user brings along the parties its rights name. See [Seed](../concepts/seed.md#adding-what-you-made-to-the-spec).

## From the command line

| Screen | Command |
| --- | --- |
| Upload DAR | `sandtable deploy dar <path> --on bank-a,bank-b` |
| DARs, packages | `sandtable deploy dars`, `sandtable deploy packages <unit>` |
| Allocate party, parties | `sandtable party add <alias> --on <validator>`, `sandtable party list` |
| Create user, users | `sandtable user add <id> --on <validator> --actAs alice`, `sandtable user list` |
| Submit | `sandtable submit create ...`, `sandtable submit exercise ...` |
| Add to spec | `sandtable spec add party\|user\|dar --id <id> --on <validator>` |
| Watch | `sandtable deploy watch`, `deploy watch start`, `deploy watch stop`, `deploy watch build [dar]`, `deploy watch bump <dar>` |

The CLI sends a DAR's path, made absolute against the directory you run it in, and the daemon reads the file itself. See the [command reference](../cli/reference.md#deploy-commands).
