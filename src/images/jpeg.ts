// The one Bun image resize and the one pdftoppm call, shared by intake's reader images (design §3 rendering) and attachment
// sizing's Shrinker Adapter (design §6).

/**
 * A JPEG at most `maxSide` px on its longer side; null when Bun cannot decode the bytes. Never larger than the source unless
 * `enlarge` (the reader's images keep their long-standing upscale to `maxSide`; a mail's copy must only ever shrink).
 */
export async function jpegWithin(bytes: Uint8Array, maxSide: number, enlarge = false): Promise<Uint8Array | null> {
  try {
    return await new Bun.Image(bytes).resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: !enlarge }).jpeg().bytes();
  } catch {
    return null;
  }
}

/** Per poppler call (pdfinfo, or one pdftoppm page); a page at 150–200 dpi renders in well under a second. */
export const POPPLER_TIMEOUT_MS = 30_000;

/**
 * A poppler tool's (or any child's) stdout for these bytes on stdin; null when it fails, is not installed, or runs past `timeoutMs` (then it is
 * killed with SIGKILL: a stuck render ignores nothing gentler, and its output is dropped anyway).
 */
export async function poppler(argv: string[], input: Uint8Array, timeoutMs = POPPLER_TIMEOUT_MS): Promise<Uint8Array | null> {
  try {
    const child = Bun.spawn(argv, { stdin: input, stdout: "pipe", stderr: "ignore", timeout: timeoutMs, killSignal: "SIGKILL" });
    const out = new Uint8Array(await new Response(child.stdout).arrayBuffer());
    return (await child.exited) === 0 ? out : null;
  } catch {
    return null;
  }
}

/**
 * Page `n` (from 1) of a PDF as a JPEG at `dpi` (pdftoppm, in the worker image); null past the last page or when it cannot render.
 * The crop box, as a PDF viewer shows it and as the text layer measures it, so a box drawn from page text sits on its words.
 */
export async function pageJpeg(pdf: Uint8Array, n: number, dpi: number, quality?: number): Promise<Uint8Array | null> {
  const page = await poppler(["pdftoppm", "-cropbox", "-jpeg", ...(quality ? ["-jpegopt", `quality=${quality}`] : []), "-r", `${dpi}`, "-f", `${n}`, "-l", `${n}`, "-singlefile", "-"], pdf);
  return page?.length ? page : null;
}
