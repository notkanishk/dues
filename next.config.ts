import type { NextConfig } from "next";

// pdfium's WASM loader is Node's to load, not the bundler's (the claim page's text layer, loaded only when needed).
// Body limits: a bill of up to 20 MB (bill-file.ts MAX_BILL_BYTES) and the form around it, through the proxy too.
// Next has one limit for every server action, not one per action; the others send small forms and check their own input.
const BILL_BODY = "21mb";
const config: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["@embedpdf/pdfium"],
  experimental: { serverActions: { bodySizeLimit: BILL_BODY }, proxyClientMaxBodySize: BILL_BODY },
};

export default config;
