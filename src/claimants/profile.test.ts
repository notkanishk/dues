import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import { build } from "@/src/claims/claims";
import { db, pool } from "@/src/db/index";
import { auditLog } from "@/src/db/schema";
import { createClaimants } from "./claimants";
import type { AuthConfig } from "./config";

// The Claimant profile through Claimants' Interface against a real Postgres (identity-access "Claimant profile",
// "Claimant time zone"): profile(actor) and updateProfile(actor, changes).

const DEMO: AuthConfig = { appOrigin: "http://127.0.0.1:3000", secure: false, oidc: null, sessionKey: "0123456789abcdef".repeat(4) };
const NOW = new Date("2026-12-01T10:00:00.000Z");
const claimants = createClaimants({
  db,
  config: DEMO,
  now: () => NOW,
  fetch: async () => {
    throw new Error("the demo login never calls Zitadel");
  },
});

const signIn = async (who: string): Promise<Actor> => {
  const response = await claimants.demoSignIn(
    new Request(`${DEMO.appOrigin}/auth/demo`, { method: "POST", body: new URLSearchParams({ who }), headers: { origin: DEMO.appOrigin } }),
  );
  const token = /dues_session=([^;]*)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
  const actor = await claimants.authenticate({ headers: new Headers({ cookie: `dues_session=${token}` }) });
  if (typeof actor === "string") throw new Error(`expected an Actor, got ${actor}`);
  return actor;
};
const EMPTY = { fullName: null, employeeCode: null, designation: null, timeZone: "Asia/Kolkata" };
let dexter: Actor;
let mickey: Actor;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  dexter = await signIn("dexter");
  mickey = await signIn("mickey");
  // Each test starts from an empty profile.
  await claimants.updateProfile(dexter, EMPTY);
});
afterAll(() => pool.end());

describe("Claimant profile", () => {
  it("Profile gaps filled once: empty at first, entered once, trimmed, and then complete", async () => {
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "", employeeCode: "", designation: "", timeZone: "Asia/Kolkata", complete: false });
    expect(await claimants.updateProfile(dexter, { fullName: "  Dexter  Lab ", employeeCode: " E-042 ", designation: "Research Scholar\n" })).toEqual({ ok: true });
    expect(await claimants.profile(dexter)).toEqual({
      name: "Dexter",
      email: "dexter@example.org",
      fullName: "Dexter  Lab",
      employeeCode: "E-042",
      designation: "Research Scholar",
      timeZone: "Asia/Kolkata",
      complete: true,
    });
    await claimants.updateProfile(dexter, EMPTY);
  });

  it("only the fields given change; blank or null clears one, and the profile is incomplete again", async () => {
    await claimants.updateProfile(dexter, { fullName: "Dexter Lab", employeeCode: "E-042", designation: "Scholar" });
    await claimants.updateProfile(dexter, { designation: "   " });
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "Dexter Lab", employeeCode: "E-042", designation: "", complete: false });
    await claimants.updateProfile(dexter, { employeeCode: null });
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "Dexter Lab", employeeCode: "", complete: false });
    await claimants.updateProfile(dexter, EMPTY);
  });

  it("a time zone is an IANA name; anything else is refused before any write", async () => {
    expect(await claimants.updateProfile(dexter, { timeZone: " Europe/Berlin " })).toEqual({ ok: true });
    expect((await claimants.profile(dexter)).timeZone).toBe("Europe/Berlin");
    for (const timeZone of ["Mars/Base", "+05:30", "", "  ", 5, null]) {
      expect(await claimants.updateProfile(dexter, { fullName: "Never stored", timeZone } as never)).toEqual({ ok: false, reason: "validation", field: "timeZone" });
    }
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "", timeZone: "Europe/Berlin" });
    await claimants.updateProfile(dexter, EMPTY);
  });

  it("a field that is not text is refused, naming it", async () => {
    expect(await claimants.updateProfile(dexter, { employeeCode: 42 } as never)).toEqual({ ok: false, reason: "validation", field: "employeeCode" });
  });

  it("each change is audited in its transaction, with the Claimant as actor and owner; no change writes nothing", async () => {
    const entries = () => db.select().from(auditLog).where(and(eq(auditLog.entityId, dexter.claimantId), eq(auditLog.event, "ProfileUpdated")));
    const before = (await entries()).length;
    await claimants.updateProfile(dexter, { employeeCode: "E-007" });
    const after = await entries();
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatchObject({ actorId: dexter.claimantId, ownerId: dexter.claimantId, command: "UpdateProfile", entity: "claimant", payload: { employeeCode: "E-007" } });
    await claimants.updateProfile(dexter, { employeeCode: "E-007" });
    expect((await entries()).length).toBe(before + 1);
    await claimants.updateProfile(dexter, EMPTY);
  });

  it("a later sign-in refreshes name and email from Zitadel and keeps what the Claimant entered", async () => {
    await claimants.updateProfile(dexter, { fullName: "Dexter Lab", employeeCode: "E-042", designation: "Scholar", timeZone: "Europe/Berlin" });
    const again = await signIn("dexter");
    expect(again.claimantId).toBe(dexter.claimantId);
    expect(await claimants.profile(again)).toMatchObject({ name: "Dexter", fullName: "Dexter Lab", employeeCode: "E-042", designation: "Scholar", timeZone: "Europe/Berlin", complete: true });
    await claimants.updateProfile(dexter, EMPTY);
  });

  it("an admin may read and update another Claimant's profile, audited with the admin as actor; a Claimant may not", async () => {
    expect(await claimants.updateProfile(mickey, { employeeCode: "E-100" }, dexter.claimantId)).toEqual({ ok: true });
    expect(await claimants.profile(mickey, dexter.claimantId)).toMatchObject({ employeeCode: "E-100" });
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, dexter.claimantId), eq(auditLog.actorId, mickey.claimantId)));
    expect(entry).toMatchObject({ ownerId: dexter.claimantId, event: "ProfileUpdated" });
    expect(await claimants.updateProfile(dexter, { employeeCode: "E-1" }, mickey.claimantId)).toEqual({ ok: false, reason: "not_found" });
    expect(await claimants.profile(dexter, mickey.claimantId)).toEqual({ ok: false, reason: "not_found" });
    expect(await claimants.updateProfile({ ...mickey, via: "mcp" }, { employeeCode: "E-1" }, dexter.claimantId)).toEqual({ ok: false, reason: "not_found" });
    await claimants.updateProfile(dexter, EMPTY);
  });

  it("Claim blocked by an incomplete profile: without an employee code the form is not built and the field is named", async () => {
    await claimants.updateProfile(dexter, { fullName: "Dexter Lab", designation: "Scholar" });
    const built = build({ claimName: "2026/December1", lines: [] }, { mail: null, fileNamePattern: null }, await claimants.profile(dexter));
    expect(built).toEqual({ ok: false, code: "missing_profile_field", fields: ["employeeCode"] });
    await claimants.updateProfile(dexter, EMPTY);
  });
});
