import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeCli } from "./claude-cli";
import { RawExtraction } from "./extractor";

// The claude-cli Adapter, driven against a fake `claude` on PATH (test/fake-claude/claude).
// Fictional bills only: invented shops, cartoon characters, made-up figures.

const FAKE = join(import.meta.dirname, "../../test/fake-claude/claude");

type Scenario = { stdout?: string; stderr?: string; exit?: number; hang?: boolean; signal?: string };

function fake(scenario: Scenario, env: Record<string, string | undefined> = {}, timeoutMs?: number) {
  const dir = mkdtempSync(join(tmpdir(), "dues-fake-claude-"));
  copyFileSync(FAKE, join(dir, "claude"));
  chmodSync(join(dir, "claude"), 0o755);
  writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
  const reader = claudeCli({
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      DATABASE_URL: "postgres://mickey:cheese@postgres:5432/dues",
      CLAUDE_CODE_OAUTH_TOKEN: "fake-oauth-token",
      ...env,
    },
    timeoutMs,
  });
  const record = () => JSON.parse(readFileSync(join(dir, "record.json"), "utf8"));
  const ran = () => existsSync(join(dir, "record.json"));
  return { reader, record, ran };
}

const nowhereHardware = {
  kind: "tax_invoice",
  vendor_name: "Nowhere Hardware",
  vendor_gstin: "29ABCDE1234F1Z5",
  bill_number: "NH/26-27/0042",
  bill_number_label: "Invoice No.",
  bill_date: "12-11-2026",
  bill_date_label: "Dated",
  grand_total: "1,234.50",
  grand_total_label: "Grand Total",
};

const success = (structured_output: unknown) =>
  JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", structured_output, session_id: "s-1" });

const bill = {
  images: [new TextEncoder().encode("fake jpeg, page 1"), new TextEncoder().encode("fake jpeg, page 2")],
  textLayer: "NOWHERE HARDWARE\nTax Invoice  Invoice No. NH/26-27/0042\nGrand Total 1,234.50",
  schema: RawExtraction,
};

describe("claude-cli Adapter", () => {
  it("runs the CLI headless with exactly the read-only flags and returns what it read", async () => {
    const { reader, record } = fake({ stdout: success({ invoices: [nowhereHardware] }) });

    expect(await reader.extract(bill)).toEqual({ status: "read", extraction: { invoices: [nowhereHardware] } });

    const [p, prompt, ...flags] = record().argv;
    expect(p).toBe("-p");
    expect(prompt).toMatch(/never guess/i);
    const schemaAt = flags.indexOf("--json-schema") + 1;
    expect(flags).toEqual([
      "--output-format", "json",
      "--json-schema", flags[schemaAt],
      "--model", "claude-opus-5-5",
      "--tools", "Read",
      "--allowedTools", "Read",
      "--disallowedTools", "mcp__*",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--permission-mode", "dontAsk",
      "--max-turns", "8",
      "--settings", '{"permissions":{"blockReadsOutsideWorkingDirectories":true}}',
    ]);
    // Contract 2 as frozen (design §3): nine fields, each value with its printed label.
    const item = JSON.parse(flags[schemaAt]).properties.invoices.items;
    expect(item.required).toEqual([
      "kind", "vendor_name", "vendor_gstin", "bill_number", "bill_number_label",
      "bill_date", "bill_date_label", "grand_total", "grand_total_label",
    ]);
    expect(item.properties.kind.enum).toEqual([
      "tax_invoice", "ecommerce_invoice", "receipt", "handwritten_bill", "payment_confirmation", "other",
    ]);
  });

  describe("sign-in and isolation", () => {
    const isolation = {
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      DISABLE_UPDATES: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
    };

    it("with a subscription token: passes only the token, isolated, without --bare", async () => {
      const { reader, record } = fake(
        { stdout: success({ invoices: [nowhereHardware] }) },
        { ANTHROPIC_API_KEY: "fake-api-key", ANTHROPIC_AUTH_TOKEN: "fake-auth-token" },
      );
      await reader.extract(bill);

      const { argv, env, cwd } = record();
      expect(argv).not.toContain("--bare");
      expect(env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: "fake-oauth-token", ...isolation });
      expect(env).not.toHaveProperty("ANTHROPIC_API_KEY"); // it would take precedence over the token
      expect(env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
      expect(env).not.toHaveProperty("DATABASE_URL"); // nothing of the worker's own environment
      expect(env.CLAUDE_CONFIG_DIR).toBeTruthy();
      expect(env.CLAUDE_CONFIG_DIR).not.toBe(cwd);
    });

    it("with a Console API key: passes only the key and adds --bare", async () => {
      const { reader, record } = fake(
        { stdout: success({ invoices: [nowhereHardware] }) },
        { CLAUDE_CODE_OAUTH_TOKEN: undefined, ANTHROPIC_API_KEY: "fake-api-key", ANTHROPIC_AUTH_TOKEN: "fake-auth-token" },
      );
      await reader.extract(bill);

      const { argv, env } = record();
      expect(argv).toContain("--bare");
      expect(env).toMatchObject({ ANTHROPIC_API_KEY: "fake-api-key", ...isolation });
      expect(env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
      expect(env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    });

    it("with no credential: refused, and the CLI never runs", async () => {
      const { reader, ran } = fake({ stdout: success({ invoices: [nowhereHardware] }) }, { CLAUDE_CODE_OAUTH_TOKEN: "" });
      expect(await reader.extract(bill)).toEqual({ status: "refused" });
      expect(ran()).toBe(false);
    });
  });

  describe("the bill's directory", () => {
    const b64 = (text: string) => Buffer.from(text).toString("base64");

    it("runs in a fresh directory holding only the bill's pages and its text layer", async () => {
      const { reader, record } = fake({ stdout: success({ invoices: [nowhereHardware] }) });
      await reader.extract(bill);

      const { cwd, files, contents } = record();
      expect(cwd).not.toBe(process.cwd());
      expect(files).toEqual(["page-1.jpg", "page-2.jpg", "text-layer.txt"]);
      expect(contents).toEqual({
        "page-1.jpg": b64("fake jpeg, page 1"),
        "page-2.jpg": b64("fake jpeg, page 2"),
        "text-layer.txt": b64(bill.textLayer),
      });
    });

    it("a photo has no text layer, so only its page is there", async () => {
      const { reader, record } = fake({ stdout: success({ invoices: [nowhereHardware] }) });
      await reader.extract({ images: [bill.images[0]], schema: RawExtraction });
      expect(record().files).toEqual(["page-1.jpg"]);
    });

    it("removes the bill's directory and the config dir after a read", async () => {
      const { reader, record } = fake({ stdout: success({ invoices: [nowhereHardware] }) });
      await reader.extract(bill);

      const { cwd, env } = record();
      expect(existsSync(cwd)).toBe(false);
      expect(existsSync(env.CLAUDE_CONFIG_DIR)).toBe(false);
    });
  });
});
