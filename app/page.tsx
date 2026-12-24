import type { Viewport } from "next";
import { Home } from "./_home/home";
import { homeActor, loadHome } from "./_home/load";
import * as W from "./_home/words";
import { isAdmin } from "@/src/books/core";
import "./_home/home.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

/** Home (build spec 22 Dec 2026): what needs you, what Dues did, the advance and the three lists; always your own. */
export default async function HomePage() {
  const actor = await homeActor();
  const view = await loadHome(actor).catch((e: unknown) => {
    console.error("home: load failed", e);
    return null;
  });
  if (view) return <Home view={view} everyone={isAdmin(actor)} />;
  return (
    <div className="home">
      <main className="page">
        <div className="region" role="alert">
          <p className="l2">{W.LOAD_FAILED}</p>
          <a className="tbtn" href="/">
            {W.TRY_AGAIN}
          </a>
        </div>
      </main>
    </div>
  );
}
