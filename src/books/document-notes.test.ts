// The admin's words for a paperless document Dues could not take (owner N1, 15 Dec 2026): every reason Intake or Books
// stores in document_problems reads as a title and one plain sentence, never as its code.
import { describe, expect, it } from "vitest";
import { documentNote, NAMED_NOT_MINE } from "@/src/books/books";

const SERVER = "ask whoever runs the Dues server";
const note = (reason: string, heldBy?: { reference: string; released: boolean }) => documentNote({ paperlessId: 12, reason, heldBy: heldBy ?? null });

describe("documentNote: an admin's words for a document Dues could not take", () => {
  it.each(["signed_out", "queued"])("%s: waiting to be read, nothing to do", (reason) => {
    expect(note(reason)).toEqual({ title: "Waiting to be read", text: "Paperless document #12 is waiting for the bill reader; nothing to do, Dues takes it in once it is read." });
  });

  it("no_owner: set its owner in Paperless, then it is sent again", () => {
    expect(note("no_owner")).toEqual({
      title: "Couldn't take in Paperless document #12",
      text: `It has no owner in Paperless, or its owner has no email: set its owner to the person who paid, then ${SERVER} to send it to Dues again.`,
    });
  });

  it("unknown_owner: the owner signs in to Dues once, then it is sent again", () => {
    expect(note("unknown_owner")).toEqual({
      title: "Couldn't take in Paperless document #12",
      text: `Its owner's email in Paperless matches no one in Dues, or more than one person: the owner signs in to Dues once with that email (or set its owner to someone who has), then ${SERVER} to send it to Dues again.`,
    });
  });

  it("not_found: deleted, or Dues may not see it", () => {
    expect(note("not_found")).toEqual({
      title: "Couldn't take in Paperless document #12",
      text: `Paperless says there is no such document: if it was deleted, nothing to do; if not, Dues isn't allowed to see it, so ${SERVER} to give Dues access and send it to Dues again.`,
    });
  });

  it("paperless_unavailable: Paperless was down for hours", () => {
    expect(note("paperless_unavailable")).toEqual({
      title: "Couldn't take in Paperless document #12",
      text: `Dues couldn't reach Paperless for hours and stopped trying: once Paperless works, ${SERVER} to send it to Dues again.`,
    });
  });

  it("failed: an error past every retry, in the server's log", () => {
    expect(note("failed")).toEqual({
      title: "Couldn't take in Paperless document #12",
      text: `Dues hit an error taking it in and stopped trying: ${SERVER} to find the error in the server's log, fix it and send it to Dues again.`,
    });
  });

  it.each(["validation: amount", "validation: total"])("%s: the amount read is not a usable one", (reason) => {
    expect(note(reason)).toEqual({
      title: "Couldn't take in Paperless document #12",
      text: `The bill reader read its amount as zero, less than zero or not in rupees, so Dues couldn't log it: ${SERVER} to look into it.`,
    });
  });

  it("the same file twice: names the Bill that holds it, nothing to do", () => {
    expect(note("same file as B-431", { reference: "B-431", released: false })).toEqual({
      title: "Same file as bill B-431",
      text: "Paperless document #12 is the same file as bill B-431, already in Dues, so it wasn't added twice; nothing to do, its owner was told in Dues.",
    });
  });

  it("the same file, its holding Bill's Expense deleted: being taken in now", () => {
    expect(note("same file as B-431", { reference: "B-431", released: true })).toEqual({
      title: "Waiting to be taken in",
      text: "Bill B-431, which held the same file, was deleted, so Dues is taking Paperless document #12 in now; nothing to do.",
    });
  });

  it("an Expense ID that is none of its owner's: taken, worth a check", () => {
    expect(note(NAMED_NOT_MINE)).toEqual({
      title: "Check Paperless document #12",
      text: "Dues took it in, but its Expense ID field names no expense of its owner's, so Dues ignored that field and matched it as usual; check it went to the right expense.",
    });
  });

  it.each(["validation: checksum", "validation: paperlessId", "forbidden", "blocked_duplicate", "locked", "some_future_code"])("%s: a safe generic sentence", (reason) => {
    expect(note(reason)).toEqual({ title: "Couldn't take in Paperless document #12", text: `Dues couldn't take it in: ${SERVER} to look into it.` });
  });

  it.each(["signed_out", "queued", "no_owner", "unknown_owner", "not_found", "paperless_unavailable", "failed", "validation: amount", "forbidden", "some_future_code", NAMED_NOT_MINE])(
    "%s: no title or sentence carries the raw code",
    (reason) => {
      const { title, text } = note(reason);
      for (const words of [title, text]) {
        expect(words).not.toContain(reason);
        expect(words).not.toMatch(/[a-z]+_[a-z]+/); // no snake_case code at all
      }
    },
  );
});
