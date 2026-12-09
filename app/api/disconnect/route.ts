import type { NextRequest } from "next/server";
import { assertSameOrigin, clearSessionCookie, errorResponse, json, SESSION_COOKIE } from "@/lib/http";
import { closeSession } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const id = req.cookies.get(SESSION_COOKIE)?.value;
    if (id) await closeSession(id);
    const res = json({ ok: true });
    clearSessionCookie(res);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
