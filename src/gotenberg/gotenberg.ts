import type { PdfConverter } from "@/src/claims/form";

// The Gotenberg Adapter of the PdfConverter Seam (design §6): .docx to PDF through Gotenberg's LibreOffice route, with
// its default fonts (spike 1.2). Gotenberg runs beside the app on the internal network (deploy/compose.yaml); the caller
// passes its base URL from GOTENBERG_URL. Source: https://gotenberg.dev/docs/routes, "Convert with LibreOffice".

/** Per conversion; a warm conversion of the form takes about 0.1 s, a cold one 0.6 s (spike 1.2). */
export const TIMEOUT_MS = 30_000;

export function gotenberg(config: { baseUrl: string; timeoutMs?: number }): PdfConverter {
  if (!config.baseUrl) throw new Error("gotenberg: the base URL is empty (GOTENBERG_URL)");
  const url = new URL("forms/libreoffice/convert", config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`);
  return {
    async convert(docx) {
      const form = new FormData();
      form.append("files", new Blob([new Uint8Array(docx)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), "form.docx");
      let res: Response;
      try {
        res = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(config.timeoutMs ?? TIMEOUT_MS) });
        // Down, busy (503, 429) or failing (5xx): try again later.
        if (res.status === 429 || res.status >= 500) return { ok: false, code: "converter_unavailable" };
        if (res.status === 200) return { ok: true, pdf: new Uint8Array(await res.arrayBuffer()) };
      } catch {
        return { ok: false, code: "converter_unavailable" }; // network or timeout
      }
      // Any other answer (400: a form field Gotenberg does not take) is a bug in this Adapter, not a passing outage.
      throw new Error(`gotenberg: unexpected status ${res.status}`);
    },
  };
}
