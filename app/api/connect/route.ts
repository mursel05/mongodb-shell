import type { NextRequest } from "next/server";
import { BlockedHostError, getClient } from "@/lib/clients";
import { assertSameOrigin, errorResponse, HttpError, json, readJson, setSessionCookie } from "@/lib/http";
import { clientIp, consume } from "@/lib/rate-limit";
import { seal, SESSION_TTL_SECONDS } from "@/lib/session-cookie";
import { sanitizeUri, UriError } from "@/lib/uri";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const ip = clientIp(req.headers);
    if (!consume("connect", ip, 10, 10)) throw new HttpError(429, "Too many connection attempts. Wait a minute and try again");

    const body = await readJson<{ uri?: unknown }>(req);
    if (typeof body.uri !== "string") throw new HttpError(400, "Missing connection string");

    let sanitized;
    try {
      sanitized = sanitizeUri(body.uri);
    } catch (err) {
      if (err instanceof UriError) throw new HttpError(400, err.message);
      throw err;
    }

    let serverVersion = "unknown";
    try {
      const client = await getClient(sanitized.uri);
      const info = await client.db("admin").command({ buildInfo: 1 }, { timeoutMS: 8_000 });
      if (typeof info.version === "string") serverVersion = info.version;
    } catch (err) {
      if (err instanceof BlockedHostError) throw new HttpError(400, err.message);
      throw new HttpError(502, `Could not connect: ${err instanceof Error ? err.message : String(err)}`);
    }

    const res = json({ db: sanitized.defaultDb, display: sanitized.display, serverVersion });
    setSessionCookie(
      res,
      seal({
        v: 1,
        uri: sanitized.uri,
        db: sanitized.defaultDb,
        display: sanitized.display,
        serverVersion,
        more: null,
        exp: Date.now() + SESSION_TTL_SECONDS * 1000,
      }),
    );
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
