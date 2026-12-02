# Follow a guide

An example can bring a guide: a walkthrough in Markdown that Sandtable shows in a panel beside its screens. Each step says what to do in the example's app and links to what to look at in Sandtable: the transaction the step made, its tree, who saw it, and the contracts it changed. This page is for both sides: following a guide, and writing one.

## The guide panel

When the spec names a guide, the sidebar shows **Guide** under the screens. It opens the panel, which stays open while you move between screens and stays open when you reload the tab. On a wide screen the panel sits beside the screen; below 1200 pixels it lies over it, and Escape or the close button hides it. On a phone the toggle is the book icon in the top bar, and following a link in the guide closes the panel so you see where it went.

The panel shows the guide's title and introduction, then its steps, one open at a time. The step you started last is open when the panel opens. Each step shows:

- whether it is started, and when;
- **Start** or **Start again**;
- once started, what each validator has received since: how many updates, linked to that validator's updates after the step started;
- the step's text, with its links.

If the example is not approved yet, the panel says so and links to the [Apps screen](open.md#the-apps-screen): its app answers only once you approve it. The guide itself is shown either way, as text: HTML in it is never interpreted.

## Starting a step

Starting a step notes where the ledger is: the offset that each validator's update collector has reached at that moment. That is the step's **mark**. Opening a step for the first time starts it, and **Start again** moves the mark to now. Start a step just before you do what it says, so its links show exactly what you did.

| | |
| --- | --- |
| Where marks are kept | `.sandtable/<network>/guide.json`, readable by you only. They survive reloads and restarts of Sandtable |
| A validator without a mark | Its collector had read nothing yet when the step started. Links to it show everything, not only what came after |
| A count that says "at least" | The collector's index starts after the mark, or the count reached 1000 |
| A count that says "unknown" | No collector reads that validator now. It is not zero |

Marks are a change: an agent needs operate access to start a step, and reading the guide is a read. From the command line:

```sh
sandtable apps guide                                     # the guide, its steps, marks, and what changed since
sandtable apps guide start 2-the-issuer-gives-alice-a-token
```

A step's id is its heading's anchor: lowercase, without punctuation, with hyphens for spaces.

## Write a guide

A guide is a Markdown file in the example's folder, named by `guide` in `sandtable.json`:

- The `#` heading is its title.
- The text before the first `##` is its introduction.
- Every `##` heading is a step, in order. `###` and `####` organize a step's text.

It uses the subset of Markdown the docs use: paragraphs, bold, italic, code, links, lists, tables, fenced code blocks with a copy button, quotes, and callouts such as `> **Tip** …`. HTML is shown as text, and an HTML comment is dropped, so a guide can carry notes for its editors. Sandtable reads at most 512 KiB of UTF-8 text from a regular file inside the example's folder, never through a symbolic link.

### Links into Sandtable

A link whose target starts with `sandtable:` opens a Sandtable screen in the main area. Write the screen's path after it:

| Link | Opens |
| --- | --- |
| `sandtable:/connect` | The Connect screen. Any screen's path works the same way: `/network`, `/apps`, `/wallet`, `/deploy`, `/ledger`, `/topology`, `/permissions`, `/agents` |
| `sandtable:/ledger/units/bank-a/updates/latest?since=step` | The newest transaction on bank-a since the step started, with its tree. When there is none yet, it says so and shows the transaction as soon as it arrives. Its privacy view, who saw it on each validator, is one click away |
| `sandtable:/ledger/units/bank-a/parties/alice/updates/latest?since=step` | The same, as alice sees it. A party goes by its alias from `seed.parties`, or by its full id |
| `sandtable:/ledger/units/bank-b?since=step` | bank-b's updates since the step started, newest first: often the place to show that a validator received nothing |
| `sandtable:/ledger/units/bank-a/parties/alice/contracts?template=Hello:Token` | alice's active `Token` contracts on bank-a, with their fields decoded. A template is `Module:Template` |
| `sandtable:/ledger/live?unit=bank-a&template=Hello:Token` | Updates as they happen, filtered |
| `sandtable:app/hello` | The app `hello` at its own address, in a new tab |

Other links work as usual: `https:` and `mailto:` open in a new tab. A relative link, such as `daml/src/Main.daml`, is shown as text, because Sandtable does not serve the example's own files.

### `since=step`

In a link inside a step, `since=step` becomes `after=<offset>`: the mark of the validator the path names, for the step the link is in. The validator is the one after `/units/`, or the `unit=` parameter. When the step is not started yet, when that validator has no mark, or in the introduction, the parameter is dropped and the link shows everything. So `updates/latest?since=step` is the transaction your step made, even when other activity came before it.

### A step that leads to everything

For each step that does something in the app, link to:

1. the app, so the reader can act: `[the app](sandtable:app/<id>)`;
2. the transaction it made, on the validator that submitted it: `updates/latest?since=step`;
3. the same transaction on the other validators, or their empty updates, which show who saw it;
4. the contracts it created or archived, by party and template.

The transaction's page leads on to its privacy view and its workflow: the transactions that created what it used, and those that later used what it created. The hello example's guide, `examples/hello/GUIDE.md`, does this for every step.

### Check the links

`sandtable check` warns about a `sandtable:` link that leads nowhere: a screen Sandtable does not have, an app, unit, or party alias the spec does not have, or `since=step` where it cannot work. Warnings do not stop the example from opening.

```text
1 warning, which does not stop it from opening:
  sandtable.json guide "2. Issue a token": sandtable:/ledger/units/bank-c/updates/latest?since=step: the spec has no unit bank-c
```
