// The Gotenberg Adapter's failure paths without a Gotenberg; the real conversion is the golden test in
// src/claims/form.test.ts, run when GOTENBERG_URL is set.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { gotenberg, PAGES_TIMEOUT_MS } from "./gotenberg";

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

  it("JPEG pages to one PDF: each page a file named in page order, merged by Gotenberg; down is converter_unavailable", async () => {
    let body = "";
    server = createServer((req, res) => {
      req.setEncoding("latin1").on("data", (c: string) => (body += c)).on("end", () => res.writeHead(200).end("%PDF-1.7"));
    });
    const url = await new Promise<string>((resolve) => server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
    const pages = Array.from({ length: 11 }, (_, i) => new Uint8Array([0xff, 0xd8, i]));
    expect(await gotenberg({ baseUrl: url }).jpegsToPdf(pages)).toEqual({ ok: true, pdf: new TextEncoder().encode("%PDF-1.7") });
    // Gotenberg merges in file-name order: zero-padded, so page 10 follows page 9.
    expect([...body.matchAll(/filename="([^"]+)"/g)].map((m) => m[1])).toEqual(pages.map((_, i) => `page-${String(i + 1).padStart(4, "0")}.jpg`));
    expect(body).toMatch(/name="stages"\r\n\r\n\[\{"op":"merge"\}\]/);
    // Gotenberg 9's LibreOffice JPEG export quality: 75, as the pages were rendered, so the rebuild does not re-inflate them.
    expect(body).toMatch(/name="nativeQuality"\r\n\r\n75\r\n/);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    expect(await gotenberg({ baseUrl: await serve(503) }).jpegsToPdf(pages)).toEqual({ ok: false, code: "converter_unavailable" });
  });

  it("JPEG pages have their own longer timeout (PAGES_TIMEOUT_MS), not the form's", async () => {
    server = createServer((req, res) => req.resume().on("end", () => setTimeout(() => res.writeHead(200).end("%PDF-1.7"), 150)));
    const url = await new Promise<string>((resolve) => server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`)));
    const adapter = gotenberg({ baseUrl: url, timeoutMs: 50 });
    expect(await adapter.convert(DOCX)).toEqual({ ok: false, code: "converter_unavailable" });
    expect(await adapter.jpegsToPdf([new Uint8Array([0xff, 0xd8])])).toMatchObject({ ok: true });
    expect(await gotenberg({ baseUrl: url, pagesTimeoutMs: 50 }).jpegsToPdf([new Uint8Array([0xff, 0xd8])])).toEqual({ ok: false, code: "converter_unavailable" });
    expect(PAGES_TIMEOUT_MS).toBe(120_000);
  });
});
