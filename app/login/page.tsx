import { claimants } from "@/src/claimants";
import { Login } from "./login";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <Login {...claimants().login(await searchParams)} />;
}
