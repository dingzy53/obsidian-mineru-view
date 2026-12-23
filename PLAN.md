# PLAN: keep merged table cells aligned when copying (mineru-view)

> Branch: `fix/merged-table-cells` (from `main`) · Date: 2026-12-23 · Status: Implemented. All local checks and the full `test:e2e` pass (Linux).
>
> Still open: pasting a merged table from a real PDF into a note, a spreadsheet and a LaTeX document.
>
> The finished QA audit plan is preserved in git history.

## Summary

| # | Problem | Severity | Evidence |
|---|---|---|---|
| 1 | Tables with merged cells are copied with values in the wrong columns | High: wrong data, no warning | Reproduced |
| 2 | An invalid character reference can stop a table's menu from opening | Low | Code reading |
| 3 | A failed E2E run is not retried | Low: CI only | Run history |

## Findings

### 1. `rowspan` and `colspan` are ignored (`src/copy/copyFormatter.ts:168-182`)

**Exists:** yes. `formatTableBoxForCopy` was run on small tables with `rowspan="2"` and `colspan="2"`; Markdown, TSV and LaTeX were all misaligned. "Copy table as HTML" is correct.

**How common:** 8 of the 12 tables in this repo's own fixtures have merged cells (2 of 4 in `attention.middle.json`, 6 of 8 in `bert.middle.json`).

**Cause:** `parseHtmlTableRows` matches `<t[dh]\b[^>]*>` and keeps only the cell content, so the spans are lost. Each row becomes a list of the cells written in it. `padCells` then adds the missing cells on the right, although they belong where the span is.

Example, the BLEU table from the Attention paper:

| | Column 1 | Column 2 | Column 3 | Column 4 | Column 5 |
|---|---|---|---|---|---|
| Row 1 now | Model | BLEU | Training Cost (FLOPs) | | |
| Row 1 correct | Model | BLEU | | Training Cost (FLOPs) | |
| Row 2 now | EN-DE | EN-FR | EN-DE | EN-FR | |
| Row 2 correct | | EN-DE | EN-FR | EN-DE | EN-FR |

The existing fixture test did not catch this because it uses the first table, which has no merged cells.

### 2. Out-of-range character references throw (`decodeCodePoint` in the same file)

**Exists:** yes, reproduced by a unit test. `String.fromCodePoint` throws a `RangeError` above `0x10FFFF`, and only `Number.isFinite` is checked. `openBoxMenu` formats every table while building the menu, outside any `try`, so text such as `&#x110000;` would stop the menu from opening. Unlikely in real output, but a one-line fix.

### 3. A failed E2E run is not retried (`.github/workflows/check-new-obsidian.yml:23-39`)

**Exists:** yes, seen in run history. QMD's dispatched E2E run failed on 2026-12-03 and the next dispatch was on 2026-12-10, for a later version update. The workflow file is byte-identical in all seven plugin repos.

**Cause:** the daily job asks for the last successful run of `GITHUB_WORKFLOW_REF`, which is the check workflow itself. That run succeeds as soon as it dispatches E2E, whatever E2E then does. The next day it looks as if the new Obsidian version was already tested.

**Current state:** in the 2026-12-22 run only the macOS desktop job did not pass. GitHub cancelled it because no hosted macOS runner was available. That is not evidence of a macOS bug, but macOS is untested for that Obsidian update.

**Fix:** compare against E2E itself.

1. Fetch recent `e2e.yml` runs with `branch: 'main'`, and keep those created after `lastObsidianUpdateTime` (with the existing 15-minute margin).
2. Any run succeeded: log and stop.
3. Any run is queued or in progress: log and stop.
4. Three or more runs failed: log and stop, so a real incompatibility does not send a failure email every day forever.
5. Otherwise dispatch `e2e.yml` on `main`.

Keep `permissions: actions: write`; it already covers reading runs. Keep the timestamp validation.

**Not changed:** the `check` job in `e2e.yml` crashes with `KeyError: 'abandoned'` on such a run, inside the third-party `alls-green` action. The run is red either way, which is correct.

**Verify:** after merging, start the check by hand (it now has a `workflow_dispatch` trigger) and read its log. The workflow only runs from `main`, so it cannot be fully checked on this branch. Apply the same file to all seven repos so they stay identical.

## Fix design

### A. Expand spans into a grid

Replace the list of rows with a grid in which every cell knows its place:

```ts
interface TableCell {
	text: string;
	/** Columns the cell covers; empty cells hold the positions after the first. */
	colspan: number;
}
```

No `covered` flag is needed: every covered position is an empty cell with `colspan` 1. LaTeX steps over the positions beside a `colspan`, and prints the ones below a `rowspan` as empty cells.

For each `<tr>`, walk the columns from the left:

1. Skip positions still covered by a `rowspan` from an earlier row, and fill them with an empty covered cell.
2. Place the next `<td>`/`<th>` at the first free position.
3. Fill the rest of its `colspan` with empty covered cells, and store for each of its columns the row where the `rowspan` ends.

Rules:

- Read spans with a small regex on the opening tag; accept double, single and no quotes.
- A missing or invalid value counts as 1. `rowspan="0"` means "to the end of the table".
- Clamp `colspan` to 1000 (the HTML limit). That alone is not enough, because many such cells still make a huge grid. So spans only count up to column 1000, or fewer in a table with more than 100 rows (100,000 positions in total). A cell after that column is kept, but its spans count as 1.
- Keep an empty `<tr>` when a `rowspan` reaches into it; drop it otherwise, as today.
- Pad short rows on the right only after placing every cell, and only in Markdown and LaTeX. TSV does not pad them today, and tables without spans must not change.
- Remove the existing `.filter(...)` on cells: its condition is always true.

No DOM parser: this file is a pure module, and its tests run without a DOM.

### B. Output

| Format | Merged cell |
|---|---|
| Markdown | Text in the top-left position, the rest empty |
| TSV | The same |
| LaTeX | `\multicolumn{n}{c}{…}` for `colspan`; empty cells below a `rowspan` |
| HTML | Unchanged |

**Decision: leave covered cells empty rather than repeating the text.** Repeating looks like real data and would double values in a spreadsheet. LaTeX does not use `\multirow`, because that needs an extra package in the user's document.

A format that MinerU itself provides (`tableFormats`) still takes precedence.

### C. Character references

Return the original text unless the code point is at most `0x10FFFF`.

## Out of scope

- Tables inside cells.
- `mineru-for-zotero` has the same function without span support (checked on GitHub). Port the fix there as a separate change in that repo.

## Order of work

1. `[x]` A and B, with tests.
2. `[x]` C, with a test.
3. `[x]` README: one line under Usage or Limitations saying merged cells become empty cells in Markdown and TSV.
4. `[x]` CI workflow. Its decisions were tested against simulated runs; check its log after merging.

Keep the AGPL source header in `copyFormatter.ts`.

## Tests to add (`test/copyFormatter.test.ts`)

- `rowspan` in the first column, in a middle column, and on the last row.
- `colspan` in the header and across a full row ("Top Leaderboard Systems" in the BERT fixture).
- One cell with both spans, and two overlapping `rowspan` cells.
- Quoted, unquoted, zero, huge and invalid span values.
- The Attention BLEU table: the first two rows exactly as in the table above.
- Every fixture table: all Markdown rows have the same number of columns.
- LaTeX: in each row, (unescaped `&` count + 1) + the sum of (width − 1) over its `\multicolumn` cells equals the column count.
- Tables without spans give exactly the same output as now.

## Verification

- `npm run build`, `npm run check:mobile`, `npm run lint`, `npm run lint:review` (no findings), `npm test`
- `npm run test:e2e:fast`
- By hand: copy a merged table in all four formats from a real PDF, and paste it into a note, a spreadsheet and a LaTeX document.

## Risks

- Output changes for every table with merged cells. That is the purpose, but mention it in the release notes.
