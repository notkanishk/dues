# Gold-set gate

ADR 0007's swap rule (task 3.2k): any change of PageText Adapter, Extractor or Locator must not score below the current combination on any field of the gold set.

The gate does not run validators. A change of validator list is not scored here.

```sh
DUES_GOLD_SET=/path/outside/the/repo bun evals/gate.ts                 # score, compare with evals/baseline.json; exit 1 if below, 2 if refused
DUES_GOLD_SET=/path/outside/the/repo bun evals/gate.ts --record        # score the current combination and record it as the baseline
bun evals/gate.ts --gold <dir> --page-text pdfium-text-layer --extractor claude-cli
```

The gold set holds real bills, so it is never committed and lives outside this repo. Only aggregate counts are printed or recorded; a bad gold bill is named by its position, never its folder or its content.

## Format

One folder per gold bill (one stored document), any name:

- `document.pdf` (or `.jpg`, `.jpeg`, `.png`): the bill as stored, read by PageText.
- `page-1.jpg`, `page-2.jpg`, ... (optional, at most 4): the rendered pages the Extractor sees.
- `expected.json`: what is printed, one entry under `invoices` per bill in the file (an Amazon file can print several), in the order the file prints them.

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

Values are as printed; `null` when the bill does not print one. `boxes` holds a reference box for each of `vendor_gstin`, `bill_number`, `bill_date`, `grand_total` the bill prints, and none for a value it does not print: page from 0, `rect` `[x0, y0, x1, y1]` in page points, origin top-left, y down (PageText's space), with `x0 < x1` and `y0 < y1`. On a text PDF it is the union of the value's characters in the text layer (`"source": "text"`, the default, to 0.01pt); on a raster bill it is drawn and checked by hand: mark it `"source": "hand"`.

## Scores

Per field, over every expected bill: **value right** (amounts compare as paise, everything else as printed, spacing aside); **boxes**, the reference boxes; **box right**, located boxes all on the reference box's page that together cover the whole reference box and reach no more than a line height past it; **not located**; **wrong**, located boxes that are not right, a box drawn for a value the bill does not print, or any value the reader gives for a bill the file does not print. Covering is exact against a text-layer reference box; a hand-drawn one allows a quarter line height of slack. A box with no width or height is never right.

A candidate fails on fewer right values or boxes, or more wrong boxes, than the baseline on any field.

The gate refuses, with exit 2, to record or compare when:

- a gold bill's files are missing or do not match the format;
- the reader could not read a gold bill: it says how many and which, by position;
- `baseline.json` does not match its format;
- the gold set changed since the baseline was recorded. `baseline.json` holds a hash of every `expected.json` and every document and page file, whatever the folder names or order: record the current combination again.

The harness itself is tested on a fictional gold set: `test/fixtures/evals/gold`, `evals/gate.test.ts`.
