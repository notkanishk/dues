"use server";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homeActor, homeBooks } from "@/app/_home/load";
import { DEFAULT_TIME_ZONE, todayIn } from "@/src/books/core";
import { claimants } from "@/src/claimants";
import type { PackageDeps } from "@/src/claim-package/claim-package";
import { gotenberg } from "@/src/gotenberg/gotenberg";
import { pageJpeg } from "@/src/images/jpeg";
import { shrinker } from "@/src/images/shrinker";
import { paperlessFromEnv } from "@/src/paperless/http";
import type { TextLayer } from "@/src/reading/pdfium-text-layer";
import { type ClaimResult, claimAct, type DetailsResult, type Prepared, prepareClaim, saveDetails } from "./act";
import { type Made, makeFiles } from "./files";

/**
 * The claim page's one way to change its claim: the signed-in person, on their own claim (claimId, the address's). made:
 * the digest of the files made on this visit, for "Yes, I sent it"; today is the person's own.
 */
export async function act(claimId: string, command: unknown, fingerprint?: string, key?: string, made?: string | null): Promise<ClaimResult> {
  const actor = await homeActor();
  if (typeof claimId !== "string") return { ok: false };
  const today = todayIn((await claimants().profile(actor)).timeZone ?? DEFAULT_TIME_ZONE, new Date());
  return claimAct(homeBooks(), actor, claimId, command, typeof fingerprint === "string" ? fingerprint : undefined, typeof key === "string" ? key : undefined, {
    today,
    made: typeof made === "string" ? made : null,
  });
}

/** Home's "Prepare claim" for one fund of the person's own. */
export async function prepare(fundId: string, key: string): Promise<Prepared> {
  const actor = await homeActor();
  if (typeof fundId !== "string" || typeof key !== "string" || !key) return { ok: false };
  return prepareClaim(homeBooks(), actor, fundId, key);
}

export async function details(fields: unknown): Promise<DetailsResult> {
  const actor = await homeActor();
  return saveDetails((a, changes) => claimants().updateProfile(a, changes), actor, fields);
}

const unavailable = { ok: false, code: "converter_unavailable" } as const;
/** No Paperless configured: every bill file is unavailable (never a guess). */
const noPaperless: PackageDeps["paperless"] = { getDocument: async () => ({ status: "unavailable", reason: "network" }), download: async () => ({ status: "unavailable", reason: "network" }) };
/** The PDF text layer, loaded only when a mail is over the limit (its WASM stays out of every other request). */
const textLayer: TextLayer = {
  source: { name: "pdfium-text-layer", model: "pdfium", version: "lazy" },
  read: async (doc) => (await import("@/src/reading/pdfium-text-layer")).pdfiumTextLayer().read(doc),
};

/**
 * "Make the files" (brief): the package for the person's own claim being prepared, in one answer, kept nowhere. The
 * transport is this action's answer itself (the zip and the form's first page as bytes): no route, no table, no file.
 */
export async function make(claimId: string): Promise<Made> {
  const actor = await homeActor();
  if (typeof claimId !== "string") return { ok: false, said: "" };
  const url = process.env.GOTENBERG_URL;
  const pdfs = url ? gotenberg({ baseUrl: url }) : null;
  return makeFiles(
    {
      books: homeBooks(),
      profile: async () => {
        const p = await claimants().profile(actor);
        return { fullName: p.fullName, employeeCode: p.employeeCode, designation: p.designation };
      },
      paperless: paperlessFromEnv() ?? noPaperless,
      converter: pdfs ?? { convert: async () => unavailable },
      shrinker: shrinker(pdfs ?? { jpegsToPdf: async () => unavailable }),
      textLayer,
      genericForm: new Uint8Array(readFileSync(join(/* turbopackIgnore: true */ process.cwd(), "src/claims/claim-form.docx"))),
      // 344 px of paper at twice the pixels: about 100 dpi of an A4 page
      pageImage: (pdf) => pageJpeg(pdf, 1, 100, 80),
    },
    actor,
    claimId,
  );
}
