import { createHash } from "node:crypto";
import { MongoClient } from "mongodb";
import { guardedLookup, isBlockedHostname } from "./net-guard";

const MAX_CLIENTS = 25;
const IDLE_MS = 5 * 60_000;

interface Entry {
  promise: Promise<MongoClient>;
  lastUsed: number;
}

const store = globalThis as typeof globalThis & { __mongoClients?: Map<string, Entry> };
store.__mongoClients ??= new Map();
const clients = store.__mongoClients;

export class BlockedHostError extends Error {}

function hostOf(address: string): string {
  const v6 = address.match(/^\[(.+)\](?::\d+)?$/);
  if (v6) return v6[1];
  return address.replace(/:\d+$/, "");
}

async function connect(uri: string): Promise<MongoClient> {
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

  const fail = () => new BlockedHostError(`Connections to private or internal addresses are not allowed (${blockedHost})`);

  try {
    await client.connect();
    await client.db("admin").command({ ping: 1 }, { timeoutMS: 8_000 });
  } catch (err) {
    await client.close().catch(() => undefined);
    throw blockedHost ? fail() : err;
  }
  if (blockedHost) {
    await client.close().catch(() => undefined);
    throw fail();
  }
  return client;
}

function sweep(now: number) {
  for (const [k, entry] of clients) {
    if (now - entry.lastUsed > IDLE_MS) {
      clients.delete(k);
      void entry.promise.then((c) => c.close()).catch(() => undefined);
    }
  }
  while (clients.size >= MAX_CLIENTS) {
    const oldest = [...clients.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    if (!oldest) break;
    clients.delete(oldest[0]);
    void oldest[1].promise.then((c) => c.close()).catch(() => undefined);
  }
}

export async function getClient(uri: string): Promise<MongoClient> {
  const now = Date.now();
  const id = createHash("sha256").update(uri).digest("hex");
  const existing = clients.get(id);
  if (existing) {
    existing.lastUsed = now;
    return existing.promise;
  }
  sweep(now);
  const promise = connect(uri);
  clients.set(id, { promise, lastUsed: now });
  promise.catch(() => clients.delete(id));
  return promise;
}

export async function dropClient(uri: string): Promise<void> {
  const id = createHash("sha256").update(uri).digest("hex");
  const entry = clients.get(id);
  if (!entry) return;
  clients.delete(id);
  await entry.promise.then((c) => c.close()).catch(() => undefined);
}
