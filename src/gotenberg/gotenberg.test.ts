// The Gotenberg Adapter's failure paths without a Gotenberg; the real conversion is the golden test in
// src/claims/form.test.ts, run when GOTENBERG_URL is set.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { gotenberg } from "./gotenberg";

const DOCX = new Uint8Array([0x50, 0x4b, 3, 4]);
let server: Server | undefined;
const serve = (status: number) =>
  new Promise<string>((resolve) => {
    server = createServer((req, res) => req.resume().on("end", () => res.writeHead(status).end("busy")));
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`));
  });
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())).then(() => (server = undefined)));

describe("Gotenberg Adapter", () => {
  it("Gotenberg down (connection refused): converter_unavailable", async () => {
    const url = await serve(200);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
    expect(await gotenberg({ baseUrl: url }).convert(DOCX)).toEqual({ ok: false, code: "converter_unavailable" });
  });

  it("Gotenberg busy or failing (503, 500): converter_unavailable", async () => {
    expect(await gotenberg({ baseUrl: await serve(503) }).convert(DOCX)).toEqual({ ok: false, code: "converter_unavailable" });
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    expect(await gotenberg({ baseUrl: await serve(500) }).convert(DOCX)).toEqual({ ok: false, code: "converter_unavailable" });
  });

  it("No answer within the timeout: converter_unavailable", async () => {
    server = createServer(() => {}); // never answers
    const url = await new Promise<string>((resolve) => server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
    expect(await gotenberg({ baseUrl: url, timeoutMs: 50 }).convert(DOCX)).toEqual({ ok: false, code: "converter_unavailable" });
    server.closeAllConnections();
  });
});
