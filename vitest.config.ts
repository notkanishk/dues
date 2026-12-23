import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    pool: "threads", // Bun: the forks pool fails (ADR 0007)
    // No DOM by default; a component test that needs one opens with `// @vitest-environment happy-dom` (owner, 12 Dec 2026: T1).
    globalSetup: ["./test/migrate-once.ts"],
    exclude: [...configDefaults.exclude, ".next/**"], // the build's standalone copy is never a test source
    // ponytail: files run one at a time: DB tests share one database and its global Reference sequences
    // (one test moves a sequence and restores it). Per-file databases if the suite ever gets slow.
    fileParallelism: false,
  },
});
