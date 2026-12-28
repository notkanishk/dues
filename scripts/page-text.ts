// The PDF text layer in its own process, for the web server (src/reading/page-text.ts childTextLayer): a PDF on stdin,
// its pages (or why not) as JSON on stdout. Killed by the caller past its time limit.
import { pdfiumTextLayer } from "../src/reading/pdfium-text-layer";

const bytes = new Uint8Array(await Bun.stdin.arrayBuffer());
await Bun.write(Bun.stdout, JSON.stringify(await pdfiumTextLayer().read({ bytes, mime: "application/pdf", checksum: "" })));
