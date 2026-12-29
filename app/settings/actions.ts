"use server";

import { z } from "zod";
import { formDeps } from "@/app/_shared/form-deps";
import { previewForm } from "@/src/claim-package/claim-package";
import { claimants } from "@/src/claimants";
import { db } from "@/src/db";
import { notifierFromEnv } from "@/src/notify/notifier";
import { homeActor, homeBooks } from "../_home/load";
import { act as run, type SettingsResult } from "./act";

/** Settings' one way to change anything: with no fingerprint, or a stale one, it previews; key makes a repeated save harmless. */
export async function act(command: unknown, fingerprint?: string, key?: string): Promise<SettingsResult> {
  const actor = await homeActor();
  return run({ books: homeBooks(), profiles: claimants() }, actor, command, typeof fingerprint === "string" ? fingerprint : undefined, typeof key === "string" ? key : undefined);
}

const endpoint = z.url({ protocol: /^https$/ }).max(2000);
const SUBSCRIPTION = z.object({ endpoint, keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }) });

/**
 * "Reminders on this device": this device's push subscription, now the signed-in person's own (the last to turn it on
 * owns the device). False: push is off here, the shape was wrong, or it is no browser's push service.
 */
export async function subscribePush(subscription: unknown): Promise<boolean> {
  const actor = await homeActor();
  const parsed = SUBSCRIPTION.safeParse(subscription);
  const notifier = notifierFromEnv(process.env, db);
  if (!parsed.success || !notifier) return false;
  return notifier.subscribe(actor.claimantId, parsed.data);
}

/** Whether this device's push is on for the signed-in person: its endpoint is stored as theirs. */
export async function pushOn(device: unknown): Promise<boolean> {
  const actor = await homeActor();
  const parsed = endpoint.safeParse(device);
  const notifier = notifierFromEnv(process.env, db);
  return parsed.success && !!notifier && notifier.subscribed(actor.claimantId, parsed.data);
}

export async function unsubscribePush(device: unknown): Promise<boolean> {
  const actor = await homeActor();
  const parsed = endpoint.safeParse(device);
  const notifier = notifierFromEnv(process.env, db);
  if (!parsed.success || !notifier) return false;
  await notifier.unsubscribe(actor.claimantId, parsed.data);
  return true;
}

type Answer = Awaited<ReturnType<typeof previewForm>>;
type Made = Extract<Answer, { ok: true }>;
/** The Fund sheet's preview answer: the claim for its mail, and page 1 of the form as a PDF and a JPEG (or why not). Kept nowhere. */
export type Previewed = Exclude<Answer, { ok: true }> | (Omit<Made, "form"> & { readonly form: Exclude<Made["form"], { ok: true }> | (Extract<Made["form"], { ok: true }> & { readonly page: Uint8Array | null }) });

/**
 * The Fund sheet's preview (SPEC fund preview §2): page 1 of this fund's form from the sample or, with last, from the
 * person's own newest claim of it; made as "Make the files" makes it, read only, the bytes in the answer.
 */
export async function preview(fundId: string, last: boolean): Promise<Previewed> {
  const actor = await homeActor();
  if (typeof fundId !== "string") return { ok: false, reason: "not_found" };
  const deps = formDeps(actor);
  const r = await previewForm({ ...deps, books: homeBooks() }, actor, fundId, last === true);
  if (!r.ok) return r;
  if (!r.form.ok) return { ...r, form: r.form };
  return { ...r, form: { ...r.form, page: await deps.pageImage(r.form.pdf) } };
}
