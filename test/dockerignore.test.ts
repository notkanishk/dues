import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { describe, expect, it } from "vitest";

// The image is built from what .dockerignore lets through. It once left out proxy.ts, so dev ran without the gate:
// signed-out requests reached static pages (the prerendered 404 for /claims and /api/anything) with no proxy at all.
// ponytail: dockerignore rules as used here (globs, "dir/", "!" re-include, last match wins); no escapes or "..".
const rules = readFileSync(new URL("../.dockerignore", import.meta.url), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => ({ include: line.startsWith("!"), glob: line.replace(/^!/, "").replace(/\/$/, "") }));

const inContext = (path: string) =>
  rules.reduce((kept, { include, glob }) => (matchesGlob(path, glob) || matchesGlob(path, `${glob}/**`) ? include : kept), true);

describe(".dockerignore", () => {
  it("lets through every file next build reads, the gate (proxy.ts) included", () => {
    for (const path of ["proxy.ts", "next.config.ts", "tsconfig.json", "package.json", "bun.lock", "app/layout.tsx", "app/login/page.tsx", "src/claimants/index.ts", "public/favicon.svg"]) {
      expect(inContext(path), path).toBe(true);
    }
  });

  it("keeps tests and local files out", () => {
    for (const path of ["proxy.test.ts", "app/api/health/route.test.ts", ".env", "private/DEPLOY.local.md", ".next/BUILD_ID"]) {
      expect(inContext(path), path).toBe(false);
    }
  });
});
