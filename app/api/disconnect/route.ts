import type { NextRequest } from "next/server";
import { dropClient } from "@/lib/clients";
import { assertSameOrigin, clearSessionCookie, errorResponse, json, SESSION_COOKIE } from "@/lib/http";
import { unseal } from "@/lib/session-cookie";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const state = unseal(req.cookies.get(SESSION_COOKIE)?.value);
    if (state) await dropClient(state.uri);
    const res = json({ ok: true });
    clearSessionCookie(res);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
