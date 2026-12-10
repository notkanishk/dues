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

  it("A redirect is never followed (the .docx goes only to the configured host); it is an Adapter bug, thrown", async () => {
    let elsewhere = 0;
    const other = createServer((req, res) => (elsewhere++, req.resume(), res.writeHead(200).end("%PDF"))).listen(0, "127.0.0.1");
    await new Promise((resolve) => other.once("listening", resolve));
    const target = `http://127.0.0.1:${(other.address() as AddressInfo).port}/`;
    server = createServer((req, res) => req.resume().on("end", () => res.writeHead(307, { location: target }).end()));
    const url = await new Promise<string>((resolve) => server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
    await expect(gotenberg({ baseUrl: url }).convert(DOCX)).rejects.toThrow("unexpected status 307");
    await new Promise<void>((resolve) => other.close(() => resolve()));
    expect(elsewhere).toBe(0);
  });

  it("A PDF over the size cap: converter_unavailable", async () => {
    server = createServer((req, res) => req.resume().on("end", () => res.writeHead(200).end("x".repeat(100)))); // chunked: no content-length
    const url = await new Promise<string>((resolve) => server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
    expect(await gotenberg({ baseUrl: url, maxBytes: 50 }).convert(DOCX)).toEqual({ ok: false, code: "converter_unavailable" });
    expect(await gotenberg({ baseUrl: url, maxBytes: 100 }).convert(DOCX)).toMatchObject({ ok: true });
  });
});
