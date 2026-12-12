# Gold-set gate

ADR 0007's swap rule (task 3.2k): any change of PageText Adapter, Extractor, Locator or validator list must not score below the current combination on any field of the gold set.

```sh
DUES_GOLD_SET=/path/outside/the/repo bun evals/gate.ts                 # score, compare with evals/baseline.json; exit 1 if below
DUES_GOLD_SET=/path/outside/the/repo bun evals/gate.ts --record        # score the current combination and record it as the baseline
bun evals/gate.ts --gold <dir> --page-text pdfium-text-layer --extractor claude-cli
```

The gold set holds real bills, so it is never committed and lives outside this repo. Only aggregate counts are printed or recorded; a bad bill is named by its position, never its folder.

## Format

One folder per bill, any name:

- `document.pdf` (or `.jpg`, `.jpeg`, `.png`): the bill as stored, read by PageText.
- `page-1.jpg`, `page-2.jpg`, ... (optional, at most 4): the rendered pages the Extractor sees.
- `expected.json`: what is printed, one entry per invoice in the file, in the order the bill prints them.

```json
{
  "invoices": [{
    "kind": "tax_invoice",
    "vendor_name": "Courage Hardware",
    "vendor_gstin": "29ABCDE1234F1ZW",
    "bill_number": "INV-0042",
    "bill_date": "12/11/2026",
    "grand_total": "4,331.00",
    "boxes": {
      "vendor_gstin": { "page": 0, "rect": [53.34, 25.55, 148.37, 37.24] },
      "grand_total": { "page": 0, "rect": [75.58, 90.55, 114.5, 102.24] }
    }
  }]
}
```

Values are as printed; `null` when the bill does not print one. `boxes` holds a reference box for each of `vendor_gstin`, `bill_number`, `bill_date`, `grand_total` the bill prints: page from 0, `rect` `[x0, y0, x1, y1]` in page points, origin top-left, y down (PageText's space). On a text PDF it is the union of the value's characters in the text layer; on a raster bill it is drawn and checked by hand.

## Scores

Per field, over every expected invoice: **value right** (amounts compare as paise, everything else as printed, spacing aside); **boxes**, the reference boxes; **box right**, a located box that covers the whole reference box and reaches no more than a line height past it, so a sliver never scores; **not located**; **wrong**, a located box that is not right, or one drawn for a value the bill does not print. A candidate fails on fewer right values or boxes, or more wrong boxes, than the baseline on any field. If the gold set changes, record the current combination again before comparing a swap.

The harness itself is tested on a fictional gold set: `test/fixtures/evals/gold`, `evals/gate.test.ts`.
