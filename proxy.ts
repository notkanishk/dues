import { type NextRequest, NextResponse } from "next/server";
import { appConfig, claimants } from "@/src/claimants";

// The gate (identity-access "Role gate"): every request needs a session, except the login, the sign-in routes and the
// health check. Runs on Node (Next 16 proxy), so it checks the session in Postgres, not just the cookie's presence.
// Next runs it before every route, prerendered ones included; it ships only because .dockerignore lists it.
// ponytail: one session lookup per request, prefetches included; fine at this scale.
const PUBLIC = new Set(["/login", "/auth/sign-in", "/auth/callback", "/auth/demo", "/auth/sign-out", "/api/health"]);
const isPublic = (path: string) => PUBLIC.has(path);

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isPublic(pathname)) return NextResponse.next();
  const result = await claimants().authenticate(request);
  if (typeof result !== "string") return NextResponse.next();
  if (pathname.startsWith("/api/")) return new NextResponse(null, { status: result === "forbidden" ? 403 : 401 });
  const login = new URL("/login", appConfig().appOrigin);
  if (result === "forbidden") login.searchParams.set("refused", "1");
  else if (pathname !== "/") login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

// Next's own assets only; everything else, files with a dot included, goes through the gate.
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
