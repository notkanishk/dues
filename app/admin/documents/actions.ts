"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { NOTHING } from "@/app/_home/words";
import { webBoss } from "@/app/web-boss";
import { createBooks } from "@/src/books/books";
import { claimants } from "@/src/claimants";
import { isAdmin } from "@/src/books/core";
import { db } from "@/src/db";
import { resendIntake } from "@/src/intake/jobs";
import { enqueueTo } from "@/src/reactions/paperless";

const signedIn = async () => {
  const actor = await claimants().authenticate({ headers: await headers() });
  if (typeof actor === "string") redirect(actor === "forbidden" ? "/login?refused=1" : "/login");
  return actor;
};

/**
 * "It's a different bill: add it" (owner P5a) on an admin's "Couldn't add Paperless document #N" item. confirm false:
 * what it will do, nothing changed; true: done, and what it did. Books decides who may (an admin by session, never on
 * their own document). The item's button waits for the admin screen (designer); this is its one way in.
 */
export async function sayDifferentBill(paperlessId: number, confirm: boolean) {
  const actor = await signedIn();
  const books = createBooks({ db, now: () => new Date(), enqueue: async (tx, job) => enqueueTo(await webBoss())(tx, job) });
  // The client's types are a hope, not a check: Books refuses any id that is not a positive whole number.
  return books.differentBill(actor, typeof paperlessId === "number" ? paperlessId : Number.NaN, { confirm: confirm === true });
}

/**
 * "Send again" (brief 28 Dec) on an admin's "Couldn't add Paperless document #N" item: what intake-resend does, through
 * the same function (resendIntake). confirm false: what it will do, nothing sent; true: sent, or why not, and the next
 * step. An admin by session only.
 */
export async function sendAgain(paperlessId: number, confirm: boolean) {
  const actor = await signedIn();
  if (!isAdmin(actor)) return { ok: false as const, reason: "forbidden" as const };
  if (typeof paperlessId !== "number" || !Number.isSafeInteger(paperlessId) || paperlessId <= 0) return { ok: false as const, reason: "validation" as const };
  const books = createBooks({ db, now: () => new Date(), enqueue: async () => {} }); // reads only, as the script's
  const r = await resendIntake(books, await webBoss(), paperlessId, { dryRun: confirm !== true });
  if ("would" in r) return { ok: true as const, changes: [r.message] };
  if (confirm !== true) return { ok: false as const, reason: "refused" as const, said: "taken" in r ? `${r.message} ${NOTHING}` : r.message };
  return { ok: true as const, changes: r.sent ? [r.message, SENT_NEXT] : "taken" in r ? [r.message, NOTHING] : [r.message] };
}
const SENT_NEXT = "This note goes once Dues adds it; if Dues still can't, it says why here.";
