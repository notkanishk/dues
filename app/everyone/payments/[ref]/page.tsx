import type { Metadata, Viewport } from "next";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { homeActor, homeBooks } from "@/app/_home/load";
import { Payment } from "@/app/payments/[ref]/payment";
import { claimants } from "@/src/claimants";
import { Denied } from "../../look";
import { nameOf } from "../../look-load";
import * as W from "../../words";
import { readPaymentLook } from "./load";
import "../../../_home/home.css";
import "../../../payments/[ref]/payment.css";
import "../../everyone.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

// Static: generateMetadata never reads the payment, so a title never records a look.
export const metadata: Metadata = { title: `${W.EVERYONE} · Dues` };

type Params = { params: Promise<{ ref: string }> };

/** Once per request (React cache): one opening, one "Read" row. */
const load = cache(async (ref: string) => {
  const actor = await homeActor();
  const profile = await claimants().profile(actor);
  return { profile, look: await readPaymentLook(homeBooks(), actor, ref, profile, nameOf(claimants(), actor), new Date()) };
});

/** A look at another person's payment (everyone spec 25 Dec): admins only; the person's own page with nothing to change. */
export default async function PaymentLookPage({ params }: Params) {
  const ref = (await params).ref;
  const { profile, look } = await load(ref);
  if (look.state !== "shown") {
    if (look.state === "denied") return <Denied name={profile.name} />;
    if (look.state === "own") redirect(`/payments/${encodeURIComponent(ref)}`);
    notFound();
  }
  return <Payment view={look.view} look={{ name: look.name }} />;
}
