// The admin's words for a paperless document Dues could not take (owner N1, 15 Dec 2026: "give correct and clear
// information always"): every reason Intake or Books stores in document_problems reads as a title and one plain sentence,
// true now, with a remedy a person can carry out. That no item carries a raw code is proved once, through items(), in
// src/intake/intake.test.ts.
import { describe, expect, it } from "vitest";
import { documentNote, NAMED_NOT_MINE, RESEND_COMMAND, resends, WHOEVER_RUNS_DUES } from "@/src/books/books";

const note = (reason: string, heldBy?: { reference: string; released: boolean }) => documentNote({ paperlessId: 12, reason, heldBy: heldBy ?? null });
const COULDNT = "Couldn't add Paperless document #12";
// The note names the admin's Send again, never the shell command (r2, 28 Dec; deploy/README.md keeps it for operators).
const resend = "choose Send again";

describe("documentNote: an admin's words for a document Dues could not take", () => {
  it("Send again (28 Dec) is offered on exactly the notes whose words end in sending it again", () => {
    const reasons = ["signed_out", "queued", NAMED_NOT_MINE, "same_file", "no_owner", "owner_no_email", "unknown_owner", "owner_email_shared", "not_found", "too_big", "paperless_unavailable", "failed", "validation: amount", "validation: total", "handover_refused", "handover_no_user", "handover_email_shared", "handover_failed", "blocked_duplicate: ledger", "blocked_duplicate: on_claim", "blocked_duplicate: shared", "blocked_duplicate: picked", "something new"];
    expect(reasons.filter(resends)).toEqual(reasons.filter((r) => note(r).text.includes(resend)));
    expect(reasons.filter(resends)).toHaveLength(14);
  });

  it("the resend command is the one an operator types on the host (deploy/README.md)", () => {
    expect(WHOEVER_RUNS_DUES).toBe("whoever runs the Dues server");
    expect(RESEND_COMMAND).toBe("docker compose --env-file .image.env exec worker bun intake-resend.js");
  });

  it.each(["signed_out", "queued"])("%s: waiting to be read, nothing to do", (reason) => {
    expect(note(reason)).toEqual({ title: "Waiting to be read", text: "Paperless document #12 is waiting for the bill reader; nothing to do, Dues adds it once it is read." });
  });

  it("no_owner: no owner in Paperless; set one, then it is sent again", () => {
    expect(note("no_owner")).toEqual({ title: COULDNT, text: `It has no owner in Paperless. Set its owner to the person who paid, then ${resend}.` });
  });

  it("owner_no_email: the owner's Paperless user has no email; a Paperless admin adds it", () => {
    expect(note("owner_no_email")).toEqual({
      title: COULDNT,
      text: `Its owner in Paperless has no email, so Dues can't tell who they are. A Paperless admin adds the email they sign in to Dues with to their Paperless user, then ${resend}.`,
    });
  });

  it("unknown_owner: nobody in Dues has the email; the owner signs in once", () => {
    expect(note("unknown_owner")).toEqual({
      title: COULDNT,
      text: `Its owner's email in Paperless matches no one in Dues. The owner signs in to Dues once with that email (given access to Dues first, if they have none), or set its owner to someone who has; then ${resend}.`,
    });
  });

  it("owner_email_shared: several people in Dues have the email; one of them gets another", () => {
    expect(note("owner_email_shared")).toEqual({
      title: COULDNT,
      text: `Its owner's email in Paperless belongs to more than one person in Dues, so Dues can't tell whose it is. Whoever manages Dues sign-in gives each person their own email, and anyone whose email changed signs in to Dues once; then ${resend}.`,
    });
  });

  it("not_found: deleted, or Dues' Paperless account may not see it", () => {
    expect(note("not_found")).toEqual({
      title: COULDNT,
      text: `Paperless says there is no such document. If it was deleted, nothing to do. If not, Dues' Paperless account isn't allowed to see it: a Paperless admin gives that account access, then ${resend}.`,
    });
  });

  it("paperless_unavailable: how long Dues tried, from PAPERLESS_RETRY (19 waits of 30 minutes)", () => {
    expect(note("paperless_unavailable")).toEqual({ title: COULDNT, text: `Dues couldn't reach Paperless for about 10 hours and stopped trying. Once Paperless works, ${resend}.` });
  });

  it("too_big: word sheet B11, add for take in, also in the remedy (Q5)", () => {
    expect(note("too_big").text).toBe(`Its file is over 50 MB, the most Dues reads, so Dues didn't read it. Its owner adds a smaller copy (a lighter scan or photo) to this same document in Paperless as a new version; if Dues hasn't added it within a few minutes, ${resend}. This note goes once Dues adds it.`);
  });

  it("failed: the error is kept with the failed job, read with the resend command's why", () => {
    expect(note("failed")).toEqual({
      title: COULDNT,
      text: `Dues hit an error adding it, still after every retry, and stopped trying. Whoever runs the Dues server reads the error (kept 60 days) with: ${RESEND_COMMAND} 12 why and fixes its cause; then choose Send again.`,
    });
  });

  it.each(["validation: amount", "validation: total"])("%s: an amount Dues can't use, and no way to log it by hand yet", (reason) => {
    expect(note(reason)).toEqual({
      title: COULDNT,
      text: `The bill reader read an amount Dues can't use, so Dues didn't log it, and Dues can't log a bill by hand yet. To have it read again, ${resend}.`,
    });
  });

  it("blocked_duplicate: ledger: already claimed before", () => {
    expect(note("blocked_duplicate: ledger")).toEqual({
      title: COULDNT,
      text: `Dues didn't add it: its number and amount match a bill already claimed before, so it would be claimed twice. Nothing to do if it is that bill. If it is a different bill, choose “It's a different bill: add it”.`,
    });
  });

  it("blocked_duplicate: on_claim: already on one of the owner's claims", () => {
    expect(note("blocked_duplicate: on_claim")).toEqual({
      title: COULDNT,
      text: `Dues didn't add it: its number and amount match another bill of its owner's already on a claim, so it would be claimed twice. Nothing to do if it is that bill; if it is a different one, ${WHOEVER_RUNS_DUES} looks into it.`,
    });
  });

  it("blocked_duplicate: shared: someone else in Dues has it", () => {
    expect(note("blocked_duplicate: shared")).toEqual({
      title: COULDNT,
      text: `Dues didn't add it: its number and amount match a bill someone else in Dues already has. Nothing to do if it is that bill; if it is a different one, ${WHOEVER_RUNS_DUES} looks into it.`,
    });
  });

  it("blocked_duplicate: picked: an admin chose another person to claim it", () => {
    expect(note("blocked_duplicate: picked")).toEqual({
      title: COULDNT,
      text: "Dues didn't add it: an admin chose another person to claim this bill, so it isn't claimed here. Nothing to do.",
    });
  });

  it("the same file twice: names the bill that holds it, nothing to do", () => {
    expect(note("same_file", { reference: "B-431", released: false })).toEqual({
      title: "Same file as bill B-431",
      text: "Paperless document #12 is the same file as bill B-431, already in Dues, so it wasn't added twice; nothing to do, its owner was told in Dues.",
    });
  });

  it("the same file, the expense holding its bill deleted: being taken in now", () => {
    expect(note("same_file", { reference: "B-431", released: true })).toEqual({
      title: "Being added",
      text: "The expense holding bill B-431, the same file, was deleted (its owner can still undo that), so Dues is adding Paperless document #12 now; nothing to do.",
    });
  });

  it("an Expense ID that is none of its owner's: taken, worth a check", () => {
    expect(note(NAMED_NOT_MINE)).toEqual({
      title: "Check Paperless document #12",
      text: "Dues added it, but its Expense ID field names no expense of its owner's, so Dues ignored that field and matched it as usual; check it went to the right expense.",
    });
  });

  it.each(["validation: checksum", "forbidden", "blocked_duplicate", "locked", "some_future_code"])("%s: a safe generic sentence", (reason) => {
    expect(note(reason)).toEqual({ title: COULDNT, text: `Dues couldn't add it: ${WHOEVER_RUNS_DUES} looks into it.` });
  });
});
