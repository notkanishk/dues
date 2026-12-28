import { type NextRequest, NextResponse } from "next/server";
import { appConfig, claimants } from "@/src/claimants";

// The gate (identity-access "Role gate"): every request needs a session, except the login, the sign-in routes, the
// health check and the paperless webhook (which checks its own shared secret). Runs on Node (Next 16 proxy), so it
// checks the session in Postgres, not just the cookie's presence.
// Next runs it before every route, prerendered ones included; it ships only because .dockerignore lists it.
// ponytail: one session lookup per request, prefetches included; fine at this scale.
const PUBLIC = new Set(["/login", "/auth/sign-in", "/auth/callback", "/auth/demo", "/auth/sign-out", "/api/health", "/api/paperless/webhook", "/favicon.svg", "/favicon-16.svg", "/manifest.webmanifest", "/sw.js"]);
const isPublic = (path: string) => PUBLIC.has(path);

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === "/login") {
    // The refused address is shown once: this render still reads the cookie, the browser drops it.
    const response = NextResponse.next();
    const forget = claimants().forgetRefusal(request);
    if (forget) {
      response.headers.append("set-cookie", forget);
      response.headers.set("cache-control", "no-store");
    }
    return response;
  }
  if (isPublic(pathname)) return NextResponse.next();
  const result = await claimants().authenticate(request);
  if (typeof result !== "string") return NextResponse.next();
  if (pathname.startsWith("/api/")) return new NextResponse(null, { status: result === "forbidden" ? 403 : 401 });
  const login = new URL("/login", appConfig().appOrigin);
  if (result === "forbidden") login.searchParams.set("refused", "1");
  else {
    // A cookie whose session has ended: the login says so ("Signed out after a while.").
    if (claimants().hasSessionCookie(request)) login.searchParams.set("expired", "1");
    if (pathname !== "/") login.searchParams.set("next", pathname + search);
  }
  return NextResponse.redirect(login);
}

// Next's own assets only; everything else, files with a dot included, goes through the gate.
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
