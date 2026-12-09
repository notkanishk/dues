// The app's one Claimants, built on first use from the environment (not at import, so `next build` needs no settings).
import { db } from "@/src/db";
import { type Claimants, createClaimants } from "./claimants";
import { type AuthConfig, authConfig } from "./config";

let config: AuthConfig | undefined;
let instance: Claimants | undefined;

export const appConfig = () => (config ??= authConfig(process.env));
export const claimants = () => (instance ??= createClaimants({ db, config: appConfig(), now: () => new Date(), fetch: (url, init) => fetch(url, init) }));
