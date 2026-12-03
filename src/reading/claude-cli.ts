import { spawn } from "node:child_process";
import { z } from "zod";
import type { ExtractInput, ExtractResult, Extractor } from "./extractor";

// The claude-cli Adapter (ADR 0006 as amended 3 Dec 2026): the Claude Code CLI, headless, reads one bill.

export const MODEL = "claude-opus-5-5";
const MAX_TURNS = 8;

const PROMPT = `You read Indian bills: GST tax invoices, e-commerce invoices, thermal receipts, handwritten shop bills and UPI payment confirmation screenshots.
Never guess.`;

export function claudeCli(opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Extractor {
  const env = opts.env ?? process.env;
  return {
    async extract(input: ExtractInput): Promise<ExtractResult> {
      const args = [
        "-p", PROMPT,
        "--output-format", "json",
        "--json-schema", JSON.stringify(z.toJSONSchema(input.schema)),
        "--model", MODEL,
        "--tools", "Read",
        "--allowedTools", "Read",
        "--disallowedTools", "mcp__*",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--permission-mode", "dontAsk",
        "--max-turns", String(MAX_TURNS),
        "--settings", JSON.stringify({ permissions: { blockReadsOutsideWorkingDirectories: true } }),
      ];
      const child = spawn("claude", args, { env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      child.stdout.on("data", (c) => (stdout += c));
      await new Promise((resolve) => child.on("close", resolve));
      return { status: "read", extraction: JSON.parse(stdout).structured_output };
    },
  };
}
