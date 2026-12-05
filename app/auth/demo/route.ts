import { claimants } from "@/src/claimants";

export const dynamic = "force-dynamic";

export const POST = (request: Request) => claimants().demoSignIn(request);
