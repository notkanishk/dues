import type { LoginState } from "@/src/claimants/claimants";

// Deliberately bare: the finalised login design replaces this. Only owner-decided words appear (no taglines).
export function Login({ state, people, next }: LoginState) {
  return (
    <main>
      <h1>Dues ex machina</h1>
      {state === "signed-out" && (
        <form action="/auth/sign-in" method="get">
          {next !== "/" && <input type="hidden" name="next" value={next} />}
          <button type="submit">Sign in with Zitadel</button>
        </form>
      )}
      {state === "demo" &&
        people.map((person) => (
          <form key={person.id} action="/auth/demo" method="post">
            <input type="hidden" name="who" value={person.id} />
            <input type="hidden" name="next" value={next} />
            <button type="submit">{person.name}</button>
          </form>
        ))}
      {/* TODO(design): the refused line's words are the owner's to choose; this placeholder stands in. */}
      {state === "refused" && <p>TODO(design)</p>}
    </main>
  );
}
