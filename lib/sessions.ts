import { randomBytes } from "node:crypto";
import { MongoClient, type AbstractCursor } from "mongodb";
import { guardedLookup, isBlockedHostname } from "./net-guard";
import { sanitizeUri } from "./uri";

const IDLE_TIMEOUT_MS = 15 * 60_000;
const MAX_SESSIONS = 200;
const MAX_SESSIONS_PER_IP = 3;

export interface Session {
  id: string;
  ip: string;
  client: MongoClient;
  db: string;
  display: string;
  serverVersion: string;
  cursor: AbstractCursor | null;
  lastUsed: number;
  busy: boolean;
}

export class SessionError extends Error {}

const store = globalThis as typeof globalThis & {
  __sessions?: Map<string, Session>;
  __sessionSweeper?: NodeJS.Timeout;
};
store.__sessions ??= new Map();
const sessions = store.__sessions;

if (!store.__sessionSweeper) {
  store.__sessionSweeper = setInterval(() => {
    const now = Date.now();
    for (const session of sessions.values()) {
      if (!session.busy && now - session.lastUsed > IDLE_TIMEOUT_MS) void closeSession(session.id);
    }
  }, 60_000);
  store.__sessionSweeper.unref();
}

export function getSession(id: string | undefined): Session | undefined {
  if (!id) return undefined;
  const session = sessions.get(id);
  if (session) session.lastUsed = Date.now();
  return session;
}

export async function closeSession(id: string): Promise<void> {
  const session = sessions.get(id);
  if (!session) return;
  sessions.delete(id);
  await session.cursor?.close().catch(() => undefined);
  await session.client.close().catch(() => undefined);
}

function hostOf(address: string): string {
  const v6 = address.match(/^\[(.+)\](?::\d+)?$/);
  if (v6) return v6[1];
  return address.replace(/:\d+$/, "");
}

export async function openSession(rawUri: string, ip: string, previousId?: string): Promise<Session> {
  if (previousId) await closeSession(previousId);

  const { uri, defaultDb, display } = sanitizeUri(rawUri);

  if (sessions.size >= MAX_SESSIONS) throw new SessionError("The server is busy. Try again in a few minutes");
  const perIp = [...sessions.values()].filter((s) => s.ip === ip).length;
  if (perIp >= MAX_SESSIONS_PER_IP) throw new SessionError("Too many open connections from your network. Disconnect one first");

  const client = new MongoClient(uri, {
    lookup: guardedLookup,
    serverSelectionTimeoutMS: 8_000,
    connectTimeoutMS: 8_000,
    socketTimeoutMS: 45_000,
    maxPoolSize: 3,
    minPoolSize: 0,
    maxIdleTimeMS: 60_000,
    appName: "mongodb.mursal.dev",
  });

  let blockedHost: string | null = null;
  client.on("serverOpening", (event) => {
    const host = hostOf(event.address);
    if (isBlockedHostname(host)) {
      blockedHost = host;
      void client.close();
    }
  });

  try {
    await client.connect();
    if (blockedHost) throw new SessionError(`Connections to private or internal addresses are not allowed (${blockedHost})`);
    const info = await client.db("admin").command({ buildInfo: 1 }, { timeoutMS: 8_000 });
    if (blockedHost) throw new SessionError(`Connections to private or internal addresses are not allowed (${blockedHost})`);

    const session: Session = {
      id: randomBytes(32).toString("base64url"),
      ip,
      client,
      db: defaultDb,
      display,
      serverVersion: typeof info.version === "string" ? info.version : "unknown",
      cursor: null,
      lastUsed: Date.now(),
      busy: false,
    };
    sessions.set(session.id, session);
    return session;
  } catch (err) {
    await client.close().catch(() => undefined);
    if (blockedHost) throw new SessionError(`Connections to private or internal addresses are not allowed (${blockedHost})`);
    throw err;
  }
}
