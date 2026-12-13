import { db, pool } from "@/src/db";
import { readerStatus } from "@/src/intake/intake";

export const dynamic = "force-dynamic";

// reader: "signed_out" while the bill reader has stopped reading until someone runs dues-claude-login (PR #56). It does
// not fail the check: the app serves, documents still log as "Couldn't read".
export async function GET() {
  try {
    await pool.query("select 1");
    return Response.json({ status: "ok", reader: await readerStatus(db) });
  } catch {
    return Response.json({ status: "database_unreachable" }, { status: 503 });
  }
}
