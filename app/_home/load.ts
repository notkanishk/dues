import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { webBoss } from "@/app/web-boss";
import { createBooks } from "@/src/books/books";
import { type Actor, todayIn } from "@/src/books/core";
import { claimants } from "@/src/claimants";
import { db } from "@/src/db";
import { enqueueTo } from "@/src/reactions/paperless";
import { readExpenses } from "./act";
import { sum } from "@/src/money/money";
import { type Books, type ClaimRead, expenseIdsFor, type HomeView, homeView, type Raw } from "./view";

/** Home's Books: commands write their follow-up jobs to the real queue, as an admin's action does. */
export const homeBooks = () => createBooks({ db, now: () => new Date(), enqueue: async (tx, job) => enqueueTo(await webBoss())(tx, job) });

/** The page's and its actions' one gate: signed out to the login, refused to the login's refusal. */
export async function homeActor(): Promise<Actor> {
  const actor = await claimants().authenticate({ headers: await headers() });
  if (typeof actor === "string") redirect(actor === "forbidden" ? "/login?refused=1" : "/login");
  return actor;
}

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`home: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/** Home's data: always the "own" view, an admin's too (Q12). */
export async function loadHome(actor: Actor, now = new Date()): Promise<HomeView> {
  return readHome(homeBooks(), actor, await claimants().profile(actor), now);
}

/** Home's reads through any Books (the tests' own, with no sign-in), for a person's name and zone. */
export async function readHome(books: Books, actor: Actor, profile: { readonly name: string; readonly timeZone: string } & NonNullable<Raw["profile"]>, now: Date): Promise<HomeView> {
  const [items, notices, home, advances, prompt, people] = await Promise.all([books.items(actor, now, "own"), books.notices(actor), books.home(actor, "own"), books.advances(actor), books.prompt(actor), books.people(actor)]).then(
    ([i, n, h, a, p, o]) => [must(i).items, must(n).notices, must(h), must(a).advances, must(p), must(o)] as const,
  );
  const expenses = await readExpenses(books, actor, expenseIdsFor(items, notices, home));
  const claimIds = [...home.filedAwaitingMoney.map((c) => c.claimId), ...items.flatMap((i) => (i.rule === "claim_unpaid" ? [i.claimId] : []))];
  const claims = new Map(
    (await Promise.all([...new Set(claimIds)].map((id) => books.claim(actor, id)))).flatMap((r): [string, ClaimRead][] =>
      r.ok ? [[r.claim.id, { id: r.claim.id, label: r.claim.label, fundId: r.claim.fundId, total: r.claim.total, exact: sum(r.claim.lines.map((l) => l.amount)), bills: r.claim.lines.length, submittedOn: r.claim.submittedOn }]] : [],
    ),
  );
  const { ok: _ok, ...lists } = home;
  const { fullName, employeeCode, designation } = profile;
  return homeView({ name: profile.name, today: todayIn(profile.timeZone, now), items, notices, home: lists, advances, prompt, expenses, claims, people, ...(fullName !== undefined && { profile: { fullName, employeeCode, designation } }) });
}
