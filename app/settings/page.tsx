import type { Metadata, Viewport } from "next";
import { claimants } from "@/src/claimants";
import { vapidKeys } from "@/src/notify/notifier";
import { homeActor, homeBooks } from "../_home/load";
import { readSettings } from "./load";
import { Settings } from "./settings";
import * as W from "./words";
import "../_home/home.css";
import "../payments/[ref]/payment.css";
import "../claims/[id]/claim.css";
import "./settings.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: `${W.SETTINGS} · Dues` };
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

/** Settings (settings spec 28 Dec 2026): you, how you pay, the funds you claim from, your trips; always your own. */
export default async function SettingsPage() {
  const actor = await homeActor();
  const view = await readSettings({ books: homeBooks(), profiles: claimants() }, actor).catch((e: unknown) => {
    console.error("settings: load failed", e);
    return null;
  });
  if (view) return <Settings view={view} pushKey={vapidKeys(process.env)?.publicKey ?? null} />;
  return (
    <div className="home set">
      <main className="page">
        <div className="region" role="alert">
          <p className="l2">{W.LOAD_FAILED}</p>
          <a className="tbtn" href="/settings">
            {W.TRY_AGAIN}
          </a>
        </div>
      </main>
    </div>
  );
}
