import type { LoginStateName } from "@/src/claimants/claimants";

// The login's words, verbatim and locked (approved R2 states, 26 Nov; R4 1A and 2A, 6 Dec). Nothing else may be said.
// The seat is where the resting line sits; a state's words step into it. `live` is the screen-reader line.

export type Seat = { readonly l1: string; readonly l2: string | null; readonly mark: "clock" | "low" | null };
export type Words = { readonly seat: Seat; readonly pill: string; readonly live: string; readonly ember: boolean };

export const REST: Seat = { l1: "God knows what you spent.", l2: "Finance doesn’t.", mark: null };
const SIGN_IN = "Sign in with Zitadel";
const NOTHING = "Nothing you did.";

export function wordsFor(state: LoginStateName, email = ""): Words {
  switch (state) {
    case "refused": {
      const l1 = `${email} has no access to Dues.`;
      const l2 = "Ask a makerspace admin for access.";
      return { seat: { l1, l2, mark: null }, pill: "Use another account", live: `${l1} ${l2}`, ember: false };
    }
    case "unreachable":
      return failure("Zitadel isn’t answering.", "Try again in a minute.", "clock");
    case "unfinished":
      return failure("Sign-in didn’t finish.", "Try again.", "clock");
    case "profile":
      return failure("Zitadel didn’t send your name or email.", "Tell a makerspace admin.", "low");
    case "expired": {
      const l1 = "Signed out after a while.";
      const l2 = "Sign in to pick up where you left off.";
      return { seat: { l1, l2, mark: null }, pill: SIGN_IN, live: `${l1} ${l2}`, ember: false };
    }
    case "signed-out":
      return { seat: REST, pill: SIGN_IN, live: "Signed out.", ember: false };
    case "signed-in":
      return { seat: REST, pill: "Signing in…", live: "Signed in.", ember: false };
    case "rest":
      return { seat: REST, pill: SIGN_IN, live: "", ember: false };
  }
}

/** Line 2 is "Nothing you did." and the next step, each kept whole on its line. */
function failure(l1: string, step: string, mark: "clock" | "low"): Words {
  return { seat: { l1, l2: `${NOTHING} ${step}`, mark }, pill: "Try again", live: `${l1} ${NOTHING} ${step}`, ember: true };
}

/** Said when the pill starts a sign-in (phase 1). */
export const LEAVING = "Signing in with Zitadel.";
