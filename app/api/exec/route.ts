import { BSON } from "mongodb";
import type { NextRequest } from "next/server";
import { execute, type MoreSpec, type ShellContext } from "@/lib/execute";
import { assertSameOrigin, errorResponse, HttpError, json, readJson } from "@/lib/http";
import { getClient, getServerInfo } from "@/lib/mongo";
import { isValidDbName } from "@/lib/parse";
import { clientIp, consume } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_MORE_CHARS = 64_000;

function decodeMore(raw: unknown): MoreSpec | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_MORE_CHARS) return null;
  try {
    const spec = BSON.EJSON.parse(raw, { relaxed: false }) as MoreSpec;
    return spec && (spec.t === "find" || spec.t === "agg") && typeof spec.c === "string" ? spec : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const ip = clientIp(req.headers);
    if (!consume("exec", ip, 30, 90)) throw new HttpError(429, "Slow down: too many commands. Wait a few seconds");

    const body = await readJson<{ command?: unknown; db?: unknown; more?: unknown }>(req);
    if (typeof body.command !== "string") throw new HttpError(400, "Missing command");

    let client;
    let info;
    try {
      [client, info] = await Promise.all([getClient(), getServerInfo()]);
    } catch (err) {
      console.error(err);
      throw new HttpError(503, "The database is unavailable right now. Try again in a moment");
    }

    const db = typeof body.db === "string" && isValidDbName(body.db) ? body.db : info.db;
    const ctx: ShellContext = { client, db, serverVersion: info.serverVersion, more: decodeMore(body.more) };
    const result = await execute(ctx, body.command);

    return json({ ...result, more: ctx.more ? BSON.EJSON.stringify(ctx.more, { relaxed: false }) : null });
  } catch (err) {
    return errorResponse(err);
  }
}
