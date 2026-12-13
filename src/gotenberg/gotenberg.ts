import type { ConverterUnavailable, PdfConverter } from "@/src/claims/form";

// The Gotenberg Adapter of the PdfConverter Seam (design §6): .docx to PDF through Gotenberg's LibreOffice route, with
// its default fonts (spike 1.2). Gotenberg runs beside the app on the internal network (deploy/compose.yaml); the caller
// passes its base URL from GOTENBERG_URL. Source: https://gotenberg.dev/docs/routes, "Convert with LibreOffice".

/** Per form conversion; a warm conversion of the form takes about 0.1 s, a cold one 0.6 s (spike 1.2). */
export const TIMEOUT_MS = 30_000;
/** Per scanned PDF rebuilt from its pages (up to 100 JPEGs, each placed and re-saved by LibreOffice): far longer than one form. */
export const PAGES_TIMEOUT_MS = 120_000;

/** The largest PDF read back. A form is under 100 KB; a bigger answer is a runaway or a wrong host, so: converter_unavailable. */
export const MAX_BYTES = 50 * 1024 * 1024;

/**
 * The Adapter: `convert` makes the form PDF from its .docx; `jpegsToPdf` rebuilds a scanned PDF from its pages as JPEGs (attachment
 * sizing, owner Q20), each page one file, through the same LibreOffice route, which places each JPEG on an A4 page and, with
 * the merge stage (Gotenberg 9: `stages`, not the old `merge` field), joins them in file-name order. LibreOffice's PDF export
 * re-encodes each JPEG at its export quality (default 90): `nativeQuality` sets it to 75, the quality the pages were rendered at,
 * so the rebuild does not re-inflate them.
 */
export function gotenberg(config: { baseUrl: string; timeoutMs?: number; pagesTimeoutMs?: number; maxBytes?: number }) {
  if (!config.baseUrl) throw new Error("gotenberg: the base URL is empty (GOTENBERG_URL)");
  const url = new URL("forms/libreoffice/convert", config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`);
  const post = async (form: FormData, timeoutMs: number): Promise<{ readonly ok: true; readonly pdf: Uint8Array } | ConverterUnavailable> => {
    const unavailable = { ok: false, code: "converter_unavailable" } as const;
    const maxBytes = config.maxBytes ?? MAX_BYTES;
    const signal = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      // manual: a redirect is never followed, so the file goes only to the configured host (as in the Paperless Adapter).
      res = await fetch(url, { method: "POST", body: form, signal, redirect: "manual" });
    } catch {
      return unavailable; // network or timeout
    }
    try {
      // Down, busy (503, 429) or failing (5xx): try again later.
      if (res.status === 429 || res.status >= 500) {
        await res.body?.cancel().catch(() => {});
        return unavailable;
      }
      if (res.status === 200) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (Number(res.headers.get("content-length")) > maxBytes) {
          await res.body?.cancel().catch(() => {});
          return unavailable;
        }
        for await (const chunk of res.body ?? []) {
          size += chunk.length;
          if (size > maxBytes) {
            await res.body?.cancel().catch(() => {});
            return unavailable;
          }
          chunks.push(chunk);
        }
        const pdf = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) pdf.set(c, (at += c.length) - c.length);
        return { ok: true, pdf };
      }
    } catch {
      return unavailable; // the body failed or timed out
    }
    await res.body?.cancel().catch(() => {});
    // Any other answer (400: a form field Gotenberg does not take) is a bug in this Adapter, not a passing outage.
    throw new Error(`gotenberg: unexpected status ${res.status}`);
  };
  return {
    convert(docx: Uint8Array) {
      const form = new FormData();
      form.append("files", new Blob([new Uint8Array(docx)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), "form.docx");
      return post(form, config.timeoutMs ?? TIMEOUT_MS);
    },
    jpegsToPdf(pages: readonly Uint8Array[]) {
      const form = new FormData();
      // Zero-padded, so file-name order is page order past page 9.
      for (const [i, page] of pages.entries()) form.append("files", new Blob([new Uint8Array(page)], { type: "image/jpeg" }), `page-${String(i + 1).padStart(4, "0")}.jpg`);
      form.append("stages", JSON.stringify([{ op: "merge" }])); // one PDF even for one page, never a zip of several
      form.append("nativeQuality", "75"); // Gotenberg 9's name for LibreOffice's JPEG export quality (8.x: `quality`)
      return post(form, config.pagesTimeoutMs ?? PAGES_TIMEOUT_MS);
    },
  };
}
