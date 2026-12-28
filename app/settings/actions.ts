"use server";

import { z } from "zod";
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
