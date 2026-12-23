import type { NextConfig } from "next";

// pdfium's WASM loader is Node's to load, not the bundler's (the claim page's text layer, loaded only when needed).
const config: NextConfig = { output: "standalone", serverExternalPackages: ["@embedpdf/pdfium"] };

export default config;
