import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { appConfig, claimants } from "@/src/claimants";

/** The route's one gate, for the page and its actions alike. Slice A answers from the in-memory fixture, so it exists
 *  only where the demo sign-in does (Q14): 404 under OIDC; signed out to the login, refused to the login's refusal. */
export async function reviewActor() {
  if (appConfig().oidc !== null) notFound();
  const actor = await claimants().authenticate({ headers: await headers() });
  if (typeof actor === "string") redirect(actor === "forbidden" ? "/login?refused=1" : "/login");
  return actor;
}
