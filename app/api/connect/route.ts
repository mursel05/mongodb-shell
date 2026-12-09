import type { NextRequest } from "next/server";
import { assertSameOrigin, errorResponse, HttpError, json, readJson, SESSION_COOKIE, setSessionCookie } from "@/lib/http";
import { clientIp, consume } from "@/lib/rate-limit";
import { openSession, SessionError } from "@/lib/sessions";
import { UriError } from "@/lib/uri";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const ip = clientIp(req.headers);
    if (!consume("connect", ip, 10, 10)) throw new HttpError(429, "Too many connection attempts. Wait a minute and try again");

    const body = await readJson<{ uri?: unknown }>(req);
    if (typeof body.uri !== "string") throw new HttpError(400, "Missing connection string");

    try {
      const session = await openSession(body.uri, ip, req.cookies.get(SESSION_COOKIE)?.value);
      const res = json({ db: session.db, display: session.display, serverVersion: session.serverVersion });
      setSessionCookie(res, session.id);
      return res;
    } catch (err) {
      if (err instanceof UriError || err instanceof SessionError) throw new HttpError(400, err.message);
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpError(502, `Could not connect: ${message}`);
    }
  } catch (err) {
    return errorResponse(err);
  }
}
