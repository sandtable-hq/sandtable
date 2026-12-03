# Workflows

The Workflows screen and its commands (PLAN.md milestone W, phase W1): each app's workflows, from the workflow specs (`sandtable-workflow/v1`, model `workflow.ts`) its app spec lists, drawn as boards with who acts in and sees each step.

```
shared/   routes and CLI commands, the check of a spec's names against the DARs' packages (names.ts), what the screen draws from a spec (view.ts), and a DvP fixture for tests and the web app's mock daemon
server/   the ServerModule: reads the specs with packages/store on every request, and the seed's DARs with packages/dar and the stack's Daml-LF protos
web/      the WebModule: the Workflows nav item and its screen
```

## Routes

| Route | Answers |
| --- | --- |
| `GET /api/workflows` | Every spec that reads and resolves, the problems of every spec (files, rules, and names the DARs lack, with the closest names they have), and whether the names were checked |
| `GET /api/workflows/:app/:id` | One spec, with the problems of its file |

A spec that breaks a rule is left out of the list, with its problems. A name the DARs lack is a problem of a spec that is still drawn. When a DAR or the Daml-LF protos cannot be read, the names are unchecked, with the reason, and none is called missing.

## Commands

`sandtable workflows check` and `sandtable workflows read <app> <id>`, which agents call as `workflows_check` and `workflows_read`. `sandtable check` reads the specs too, with packages/store, and reports their files and rules without the daemon.

## Tests

`shared/names.test.ts` and `shared/view.test.ts` run without anything else. `server/workflows.test.ts` reads a project written to a temporary folder, with the packages given.

## Not done yet

- Runs: grouping the transactions matched to steps into runs (W3), and comparing who saw each step with who the spec expects (W4). Matching itself (W2) is in `packages/workflow-match`, and the Ledger feature runs it; this screen links a workflow and each step to the Ledger's Live view, filtered to them.
- Condition field paths are not checked against the templates' fields.
- Specs listed by URL: reported, not downloaded.
- Run keys' field paths are not checked against the templates' fields.
