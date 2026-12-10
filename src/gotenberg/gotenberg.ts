import type { PdfConverter } from "@/src/claims/form";

// The Gotenberg Adapter of the PdfConverter Seam (design §6): .docx to PDF through Gotenberg's LibreOffice route, with
// its default fonts (spike 1.2). Gotenberg runs beside the app on the internal network (deploy/compose.yaml); the caller
// passes its base URL from GOTENBERG_URL. Source: https://gotenberg.dev/docs/routes, "Convert with LibreOffice".

/** Per conversion; a warm conversion of the form takes about 0.1 s, a cold one 0.6 s (spike 1.2). */
export const TIMEOUT_MS = 30_000;

/** The largest PDF read back. A form is under 100 KB; a bigger answer is a runaway or a wrong host, so: converter_unavailable. */
export const MAX_BYTES = 50 * 1024 * 1024;

export function gotenberg(config: { baseUrl: string; timeoutMs?: number; maxBytes?: number }): PdfConverter {
  if (!config.baseUrl) throw new Error("gotenberg: the base URL is empty (GOTENBERG_URL)");
  const url = new URL("forms/libreoffice/convert", config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`);
  return {
    async convert(docx) {
      const form = new FormData();
      form.append("files", new Blob([new Uint8Array(docx)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), "form.docx");
      const unavailable = { ok: false, code: "converter_unavailable" } as const;
      const maxBytes = config.maxBytes ?? MAX_BYTES;
      const signal = AbortSignal.timeout(config.timeoutMs ?? TIMEOUT_MS);
      let res: Response;
      try {
        // manual: a redirect is never followed, so the .docx goes only to the configured host (as in the Paperless Adapter).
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
    },
  };
}
