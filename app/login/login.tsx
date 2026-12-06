import type { LoginState } from "@/src/claimants/claimants";
import { wordsFor } from "./words";

// Bare: the approved design replaces this markup. Only owner-decided words appear (words.ts).
export function Login({ state, email, people, next }: LoginState) {
  const words = wordsFor(state, email);
  const demo = people.length > 0;
  return (
    <main>
      <h1 aria-label="Dues ex machina" />
      <p>
        <span>{words.seat.l1}</span> {words.seat.l2 && <span>{words.seat.l2}</span>}
      </p>
      {demo ? (
        <form action="/auth/demo" method="post" aria-labelledby="demo-label">
          <span id="demo-label">Dev demo</span>
          <input type="hidden" name="next" value={next} />
          {people.map((person) => (
            <button key={person.id} type="submit" name="who" value={person.id}>
              {person.name}
            </button>
          ))}
        </form>
      ) : (
        <form action="/auth/sign-in" method="get">
          {next !== "/" && <input type="hidden" name="next" value={next} />}
          {state === "refused" && <input type="hidden" name="prompt" value="select_account" />}
          <button type="submit">{words.pill}</button>
        </form>
      )}
      <p>
        Divine intervention, locally fabricated.<span aria-hidden="true">·</span>Powered by Paperless
      </p>
      <p role="status" aria-live="polite" className="sr" />
    </main>
  );
}
