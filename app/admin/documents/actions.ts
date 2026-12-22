"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { webBoss } from "@/app/web-boss";
import { createBooks } from "@/src/books/books";
import { claimants } from "@/src/claimants";
import { db } from "@/src/db";
import { enqueueTo } from "@/src/reactions/paperless";

/**
 * "It's a different bill: add it" (owner P5a) on an admin's "Couldn't take in Paperless document #N" item. confirm false:
 * what it will do, nothing changed; true: done, and what it did. Books decides who may (an admin by session, never on
 * their own document). The item's button waits for the admin screen (designer); this is its one way in.
 */
export async function sayDifferentBill(paperlessId: number, confirm: boolean) {
  const actor = await claimants().authenticate({ headers: await headers() });
  if (typeof actor === "string") redirect(actor === "forbidden" ? "/login?refused=1" : "/login");
  const books = createBooks({ db, now: () => new Date(), enqueue: async (tx, job) => enqueueTo(await webBoss())(tx, job) });
  // The client's types are a hope, not a check: Books refuses any id that is not a positive whole number.
  return books.differentBill(actor, typeof paperlessId === "number" ? paperlessId : Number.NaN, { confirm: confirm === true });
}
