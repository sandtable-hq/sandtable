# docs

| File | Purpose |
| --- | --- |
| `spike-findings.md` | Results of the M0 experiments E1 to E10 in the Milestones section of PLAN.md: commands, observations, numbers, and the decision each one settles. Every `[M0]` tag in the plan is resolved here. To be written during M0 |
| `site/` | The user documentation: one Markdown page per topic, in a folder per section, and `nav.json` with the order. `apps/docs` renders it, and `npm run docs` serves it. Three pages are generated from the code by `npm run docs:generate`. `site/contributing/docs.md` says how to keep it current |
