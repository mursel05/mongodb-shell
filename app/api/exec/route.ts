import type { NextRequest } from "next/server";
import { execute } from "@/lib/execute";
import { assertSameOrigin, errorResponse, HttpError, json, readJson, SESSION_COOKIE } from "@/lib/http";
import { clientIp, consume } from "@/lib/rate-limit";
import { getSession } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const ip = clientIp(req.headers);
    if (!consume("exec", ip, 30, 90)) throw new HttpError(429, "Slow down: too many commands. Wait a few seconds");

    const session = getSession(req.cookies.get(SESSION_COOKIE)?.value);
    if (!session) throw new HttpError(401, "Not connected. Your session may have expired. Connect again");

    const body = await readJson<{ command?: unknown }>(req);
    if (typeof body.command !== "string") throw new HttpError(400, "Missing command");
    if (session.busy) throw new HttpError(409, "The previous command is still running");

    session.busy = true;
    try {
      return json(await execute(session, body.command));
    } finally {
      session.busy = false;
      session.lastUsed = Date.now();
    }
  } catch (err) {
    return errorResponse(err);
  }
}
