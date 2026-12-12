import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { claimants } from "@/src/claimants";

export const dynamic = "force-dynamic";

// Placeholder Home: who is signed in, and the way out.
export default async function Home() {
  const actor = await claimants().authenticate({ headers: await headers() });
  if (typeof actor === "string") redirect(actor === "forbidden" ? "/login?refused=1" : "/login");
  const { name } = await claimants().profile(actor);
  return (
    <main>
      <p>{name}</p>
      <form action="/auth/sign-out" method="post">
        <button type="submit">Sign out</button>
      </form>
    </main>
  );
}
