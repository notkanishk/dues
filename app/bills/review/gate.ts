import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { claimants } from "@/src/claimants";

/** The route's one gate, for the page, its actions and its files alike: the signed-in person, who sees only their own
 *  bills (decided 23 Dec, item 3). Signed out to the login, refused to the login's refusal. */
export async function reviewActor() {
  const actor = await claimants().authenticate({ headers: await headers() });
  if (typeof actor === "string") redirect(actor === "forbidden" ? "/login?refused=1" : "/login");
  return actor;
}
