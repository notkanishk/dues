import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { homeActor, homeBooks } from "@/app/_home/load";
import { claimants } from "@/src/claimants";
import { readPayment } from "./load";
import { Payment } from "./payment";
import * as W from "./words";
import "../../_home/home.css";
import "./payment.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

type Params = { params: Promise<{ ref: string }> };

/** The person's own payment by the number in the address, once per request; null: not found, not theirs, deleted. */
const load = cache(async (ref: string) => {
  const actor = await homeActor();
  return readPayment(homeBooks(), actor, ref, await claimants().profile(actor), new Date());
});

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const view = await load((await params).ref);
  return view ? { title: `${W.spoken(view.online, view.ref).replace(/: $/, "")} · Dues` } : {};
}

/** One payment's page (payment spec 23 Dec): always the person's own, an admin's too (brief 23 Dec). */
export default async function PaymentPage({ params }: Params) {
  const view = await load((await params).ref);
  if (!view) notFound();
  return <Payment view={view} />;
}
