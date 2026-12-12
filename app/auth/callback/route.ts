import { claimants } from "@/src/claimants";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => claimants().callback(request);
