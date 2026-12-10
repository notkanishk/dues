import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/src/books/core";

// Spec test 6: the route's gate and sign-in, and the action passing the seam's answer through untouched.
const state: { oidc: object | null; actor: Actor | "unauthenticated" | "forbidden" } = { oidc: null, actor: "unauthenticated" };
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("@/src/claimants", () => ({
  appConfig: () => ({ oidc: state.oidc }),
  claimants: () => ({ authenticate: async () => state.actor }),
}));
vi.mock("./review", () => ({ Review: () => null }));

let n = 0;
beforeEach(() => {
  state.oidc = null;
  state.actor = { claimantId: `page-${n++}`, roles: ["claimant"], via: "session" };
});
const page = async (q: Record<string, string> = {}) => (await import("./page")).default({ searchParams: Promise.resolve(q) });

describe("/bills/review", () => {
  it("signed out: to the login", async () => {
    state.actor = "unauthenticated";
    await expect(page()).rejects.toThrow("redirect:/login");
  });

  it("with the gate off (OIDC, no demo sign-in): 404, before anything else", async () => {
    state.oidc = { issuer: "https://auth.example.edu" };
    state.actor = "unauthenticated";
    await expect(page()).rejects.toThrow("notFound");
  });

  it("signed in on a dev deployment: the batch for the screen", async () => {
    const el = (await page({ bill: "B-432" })) as { props: { batch: { bills: { ref: string }[] }; start: string } };
    expect(el.props.batch.bills.map((b) => b.ref)).toEqual(["B-431", "B-432", "B-433", "B-434", "B-435"]);
    expect(el.props.start).toBe("B-432");
  });

  it("the first load's tab title names the bill on the bench", async () => {
    const meta = (q: Record<string, string>) => import("./page").then((m) => m.generateMetadata({ searchParams: Promise.resolve(q) }));
    expect((await meta({})).title).toBe("Review bill B-431 · Dues");
    expect((await meta({ bill: "B-433" })).title).toBe("Review bill B-433 · Dues");
    expect((await meta({ bill: "B-999" })).title).toBe("Review bill B-431 · Dues"); // an unknown bill opens on the first, as the screen does
  });

  it("the action returns a refusal untouched, and sends the signed-out to the login", async () => {
    const { act } = await import("./actions");
    const { billReview } = await import("@/src/review/bill-review");
    const { visit, bills } = await billReview().load(state.actor as Actor);
    const r = await act({ type: "confirm-bill", ref: "B-432", version: bills[1].version, visit });
    expect(r).toEqual({ ok: false, refusal: { why: "stops", count: 1 }, bills: [bills[1]] });
    state.actor = "unauthenticated";
    await expect(act({ type: "undo-last", visit, steps: 1 })).rejects.toThrow("redirect:/login");
  });

  it("the actions keep the route's gate: 404 with the gate off, the refused to the login's refusal", async () => {
    const { act, reload } = await import("./actions");
    const cmd = { type: "undo-last", visit: "v", steps: 1 } as const;
    state.oidc = { issuer: "https://auth.example.edu" };
    await expect(act(cmd)).rejects.toThrow("notFound");
    await expect(reload("v")).rejects.toThrow("notFound");
    state.oidc = null;
    state.actor = "forbidden";
    await expect(act(cmd)).rejects.toThrow("redirect:/login?refused=1");
    await expect(reload("v")).rejects.toThrow("redirect:/login?refused=1");
  });

  it("reaches the fixture only through the seam, so slice B swaps billReview() alone", () => {
    const here = new URL(".", import.meta.url);
    const src = readdirSync(here).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    expect(src.filter((f) => readFileSync(new URL(f, here), "utf8").includes("review/fixture"))).toEqual([]);
  });
});
