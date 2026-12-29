// The form's making, as "Make the files" and the Fund sheet's preview both do it (SPEC fund preview §2): one converter,
// one read of the bundled generic form, one page image, the person's own profile. Server only (env, file system).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Actor } from "@/src/books/core";
import { claimants } from "@/src/claimants";
import type { PackageDeps } from "@/src/claim-package/claim-package";
import { gotenberg } from "@/src/gotenberg/gotenberg";
import { pageJpeg } from "@/src/images/jpeg";

const unavailable = { ok: false, code: "converter_unavailable" } as const;

export function formDeps(actor: Actor) {
  const url = process.env.GOTENBERG_URL;
  const pdfs = url ? gotenberg({ baseUrl: url }) : null;
  return {
    pdfs,
    unavailable,
    converter: (pdfs ?? { convert: async () => unavailable }) satisfies PackageDeps["converter"],
    genericForm: new Uint8Array(readFileSync(join(/* turbopackIgnore: true */ process.cwd(), "src/claims/claim-form.docx"))),
    profile: async () => {
      const p = await claimants().profile(actor);
      return { fullName: p.fullName, employeeCode: p.employeeCode, designation: p.designation };
    },
    // 344 px of paper at twice the pixels: about 100 dpi of an A4 page
    pageImage: (pdf: Uint8Array) => pageJpeg(pdf, 1, 100, 80),
  };
}
