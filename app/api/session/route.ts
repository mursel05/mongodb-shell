import type { NextRequest } from "next/server";
import { json, SESSION_COOKIE } from "@/lib/http";
import { unseal } from "@/lib/session-cookie";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const state = unseal(req.cookies.get(SESSION_COOKIE)?.value);
  if (!state) return json({ connected: false });
  return json({ connected: true, db: state.db, display: state.display, serverVersion: state.serverVersion });
}
