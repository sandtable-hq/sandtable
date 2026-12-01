# examples

Examples are repositories that others write and people open with Sandtable: a spec, a DAR, a static UI, and a guide (PLAN.md section 18, "A. Apps and examples", and decision 26). Sandtable itself ships two:

| Folder | Holds |
| --- | --- |
| `template/` | The starting point an author copies into a repository of their own: a spec with an SV, two validators, two parties, two users, one DAR, and one app; a minimal Daml model and its built DAR; a static UI; the client module; a guide; and a README on building, checking, and publishing |
| `hello/` | The hello example, built from the template: an issuer gives alice a token on bank-a, alice offers it to bob on bank-b, and bob accepts. Its guide links each step to the transaction it made, its tree, who saw it, and the contracts it changed |
| `test/` | Tests that run with `npm test`, without Docker: the client module against a stub gateway, and each example's spec, files, apps, DAR checksum, copy of the client module, and guide links |

The canonical client module is `template/ui/sandtable.js`. Every example's UI holds an unchanged copy, which `test/examples.test.ts` checks. It is plain JavaScript with JSDoc types, so browsers load it unbuilt; `tsconfig.json` type-checks it where the tests import it.

The examples have no `package.json` and no dependencies: what an author copies runs as it is. Their DARs are built with `dpm` and committed next to the Daml sources, with their sha256 in each README. `daml.yaml` names the Daml SDK the DAR was built with, which is a version string outside `stacks/`: `dpm` needs it, and an example is meant to be copied out of this repository.

The live check of `hello` is the qualification suite `e2e/examples/hello.qual.ts`.

Owned by the example side of phase A2. See `docs/site/apps/write.md` for the author's guide.
