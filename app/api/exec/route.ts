import { BSON } from "mongodb";
import type { NextRequest } from "next/server";
import { BlockedHostError, getClient } from "@/lib/clients";
import { execute, type MoreSpec, type ShellContext } from "@/lib/execute";
import { assertSameOrigin, errorResponse, HttpError, json, readJson, SESSION_COOKIE, setSessionCookie } from "@/lib/http";
import { clientIp, consume } from "@/lib/rate-limit";
import { MAX_COOKIE_CHARS, seal, unseal } from "@/lib/session-cookie";
import { sanitizeUri } from "@/lib/uri";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function decodeMore(raw: string | null): MoreSpec | null {
  if (!raw) return null;
  try {
    return BSON.EJSON.parse(raw, { relaxed: false }) as MoreSpec;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const ip = clientIp(req.headers);
    if (!consume("exec", ip, 30, 90)) throw new HttpError(429, "Slow down: too many commands. Wait a few seconds");

    const state = unseal(req.cookies.get(SESSION_COOKIE)?.value);
    if (!state) throw new HttpError(401, "Not connected. Your session may have expired. Connect again");

    const body = await readJson<{ command?: unknown }>(req);
    if (typeof body.command !== "string") throw new HttpError(400, "Missing command");

    let client;
    try {
      client = await getClient(sanitizeUri(state.uri).uri);
    } catch (err) {
      if (err instanceof BlockedHostError) throw new HttpError(400, err.message);
      throw new HttpError(502, `Lost connection: ${err instanceof Error ? err.message : String(err)}`);
    }

    const ctx: ShellContext = { client, db: state.db, serverVersion: state.serverVersion, more: decodeMore(state.more) };
    const result = await execute(ctx, body.command);

    let more = ctx.more ? BSON.EJSON.stringify(ctx.more, { relaxed: false }) : null;
    let token = seal({ ...state, db: ctx.db, more });
    if (token.length > MAX_COOKIE_CHARS && more) {
      more = null;
      token = seal({ ...state, db: ctx.db, more });
      result.output = result.output.replace(/\nType "it" for more$/, '\nMore results available. The query is too large to page with "it", so add .skip() to continue');
    }

    const res = json(result);
    setSessionCookie(res, token);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
