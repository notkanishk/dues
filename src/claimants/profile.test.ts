import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Actor, todayIn } from "@/src/books/core";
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
const EMPTY = { fullName: null, employeeCode: null, designation: null, timeZone: "Asia/Kolkata", nudgeAt: "09:00" };
let dexter: Actor;
let mickey: Actor;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  dexter = await signIn("dexter");
  mickey = await signIn("mickey");
});
// Each test starts from an empty profile.
beforeEach(async () => {
  await claimants.updateProfile(dexter, EMPTY);
});
afterAll(() => pool.end());

describe("Claimant profile", () => {
  it("Profile gaps filled once: empty at first, entered once, trimmed, and then complete", async () => {
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "", employeeCode: "", designation: "", timeZone: "Asia/Kolkata", complete: false });
    expect(await claimants.updateProfile(dexter, { fullName: "  Dexter  Lab ", employeeCode: " EMP 42 ", designation: "Research Scholar\n" })).toEqual({ ok: true });
    expect(await claimants.profile(dexter)).toEqual({
      name: "Dexter",
      email: "dexter@example.org",
      fullName: "Dexter Lab",
      employeeCode: "EMP 42",
      designation: "Research Scholar",
      timeZone: "Asia/Kolkata",
      nudgeAt: "09:00",
      complete: true,
    });
  });

  it("Daily time: the daily nudge's time is HH:MM, 09:00 until set; anything else is refused before any write", async () => {
    expect(await claimants.updateProfile(dexter, { nudgeAt: "18:30" })).toEqual({ ok: true });
    expect((await claimants.profile(dexter)).nudgeAt).toBe("18:30");
    for (const nudgeAt of ["24:00", "9:00", "18:60", "6pm", "", null, 900]) {
      expect(await claimants.updateProfile(dexter, { fullName: "Never stored", nudgeAt } as never)).toEqual({ ok: false, reason: "validation", field: "nudgeAt" });
    }
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "", nudgeAt: "18:30" });
  });

  it("only the fields given change; blank or null clears one, and the profile is incomplete again", async () => {
    await claimants.updateProfile(dexter, { fullName: "Dexter Lab", employeeCode: "EMP 42", designation: "Scholar" });
    await claimants.updateProfile(dexter, { designation: "   " });
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "Dexter Lab", employeeCode: "EMP 42", designation: "", complete: false });
    await claimants.updateProfile(dexter, { employeeCode: null });
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "Dexter Lab", employeeCode: "", complete: false });
  });

  it("a time zone is an IANA name; anything else is refused before any write", async () => {
    expect(await claimants.updateProfile(dexter, { timeZone: " Europe/Berlin " })).toEqual({ ok: true });
    expect((await claimants.profile(dexter)).timeZone).toBe("Europe/Berlin");
    for (const timeZone of ["Mars/Base", "+05:30", "", "  ", 5, null]) {
      expect(await claimants.updateProfile(dexter, { fullName: "Never stored", timeZone } as never)).toEqual({ ok: false, reason: "validation", field: "timeZone" });
    }
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "", timeZone: "Europe/Berlin" });
  });

  it("control characters, line breaks and bidi controls become one space; the stored text is collapsed and trimmed", async () => {
    await claimants.updateProfile(dexter, { fullName: "Dexter\r\nBcc:\u0007 x\u2028Lab\u202E", employeeCode: "EMP\u200F\u0085 42", designation: "\tResearch   Scholar " });
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "Dexter Bcc: x Lab", employeeCode: "EMP 42", designation: "Research Scholar" });
    expect(await claimants.updateProfile(dexter, { fullName: "\u202E\n" })).toEqual({ ok: true });
    expect((await claimants.profile(dexter)).fullName).toBe("");
    await claimants.updateProfile(dexter, { fullName: "\u200B\uFEFF" });
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: "", complete: false });
  });

  it("full name, employee code and designation hold at most 120 characters; a longer one is refused, naming the field", async () => {
    const edge = "x".repeat(120);
    expect(await claimants.updateProfile(dexter, { fullName: edge, employeeCode: edge, designation: edge })).toEqual({ ok: true });
    for (const field of ["fullName", "employeeCode", "designation"] as const) {
      expect(await claimants.updateProfile(dexter, { [field]: "y".repeat(121) })).toEqual({ ok: false, reason: "validation", field });
    }
    expect(await claimants.profile(dexter)).toMatchObject({ fullName: edge });
  });

  it("the zone is stored by its canonical name, whatever its case", async () => {
    await claimants.updateProfile(dexter, { timeZone: " asia/kolkata " });
    expect((await claimants.profile(dexter)).timeZone).toBe("Asia/Kolkata");
    await claimants.updateProfile(dexter, { timeZone: "europe/berlin" });
    expect((await claimants.profile(dexter)).timeZone).toBe("Europe/Berlin");
  });

  it("an old spelling, as a browser's zone list or the device gives it, is stored by its IANA name (brief r2 item 8)", async () => {
    for (const [typed, stored] of [["Asia/Calcutta", "Asia/Kolkata"], ["asia/calcutta", "Asia/Kolkata"], ["Europe/Kiev", "Europe/Kyiv"], ["Asia/Saigon", "Asia/Ho_Chi_Minh"]]) {
      expect(await claimants.updateProfile(dexter, { timeZone: typed! })).toEqual({ ok: true });
      expect((await claimants.profile(dexter)).timeZone).toBe(stored);
    }
  });

  it("a stored zone the runtime does not know gives the default's today, not a throw", () => {
    expect(todayIn("Mars/Base", new Date("2026-11-30T19:30:00Z"))).toBe("2026-12-01");
  });

  it("today at the extremes: 23:30 UTC on 30 November is 1 December at UTC+14 and 30 November at UTC-11; 10:30 UTC on 1 December is 2 December at UTC+14 and still 30 November at UTC-11", () => {
    const late = new Date("2026-11-30T23:30:00Z");
    expect(todayIn("Pacific/Kiritimati", late)).toBe("2026-12-01");
    expect(todayIn("Pacific/Pago_Pago", late)).toBe("2026-11-30");
    const morning = new Date("2026-12-01T10:30:00Z");
    expect(todayIn("Pacific/Kiritimati", morning)).toBe("2026-12-02");
    expect(todayIn("Pacific/Pago_Pago", morning)).toBe("2026-11-30");
  });

  it("a field that is not text is refused, naming it", async () => {
    expect(await claimants.updateProfile(dexter, { employeeCode: 42 } as never)).toEqual({ ok: false, reason: "validation", field: "employeeCode" });
  });

  it("each change is audited in its transaction, with the Claimant as actor and owner; no change writes nothing", async () => {
    const entries = () => db.select().from(auditLog).where(and(eq(auditLog.entityId, dexter.claimantId), eq(auditLog.event, "ProfileUpdated"))).orderBy(auditLog.at, auditLog.id);
    const before = (await entries()).length;
    await claimants.updateProfile(dexter, { employeeCode: "EMP 7" });
    const after = await entries();
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatchObject({ actorId: dexter.claimantId, ownerId: dexter.claimantId, command: "UpdateProfile", entity: "claimant", payload: { employeeCode: "EMP 7" } });
    await claimants.updateProfile(dexter, { employeeCode: "EMP 7" });
    expect((await entries()).length).toBe(before + 1);
  });

  it("a later sign-in refreshes name and email from Zitadel and keeps what the Claimant entered", async () => {
    await claimants.updateProfile(dexter, { fullName: "Dexter Lab", employeeCode: "EMP 42", designation: "Scholar", timeZone: "Europe/Berlin" });
    const again = await signIn("dexter");
    expect(again.claimantId).toBe(dexter.claimantId);
    expect(await claimants.profile(again)).toMatchObject({ name: "Dexter", fullName: "Dexter Lab", employeeCode: "EMP 42", designation: "Scholar", timeZone: "Europe/Berlin", complete: true });
  });

  it("an admin may read and update another Claimant's profile, audited with the admin as actor; a Claimant may not", async () => {
    expect(await claimants.updateProfile(mickey, { employeeCode: "EMP 100" }, dexter.claimantId)).toEqual({ ok: true });
    expect(await claimants.profile(mickey, dexter.claimantId)).toMatchObject({ employeeCode: "EMP 100" });
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, dexter.claimantId), eq(auditLog.actorId, mickey.claimantId)));
    expect(entry).toMatchObject({ ownerId: dexter.claimantId, event: "ProfileUpdated" });
    expect(await claimants.updateProfile(dexter, { employeeCode: "EMP 1" }, mickey.claimantId)).toEqual({ ok: false, reason: "not_found" });
    expect(await claimants.profile(dexter, mickey.claimantId)).toEqual({ ok: false, reason: "not_found" });
    expect(await claimants.updateProfile({ ...mickey, via: "mcp" }, { employeeCode: "EMP 1" }, dexter.claimantId)).toEqual({ ok: false, reason: "not_found" });
  });

  it("Claim blocked by an incomplete profile: without an employee code the form is not built and the field is named", async () => {
    await claimants.updateProfile(dexter, { fullName: "Dexter Lab", designation: "Scholar" });
    const built = build({ claimName: "2026/December1", lines: [] }, { mail: null, fileNamePattern: null }, await claimants.profile(dexter));
    expect(built).toEqual({ ok: false, code: "missing_profile_field", fields: ["employeeCode"] });
  });
});
