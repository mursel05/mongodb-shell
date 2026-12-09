import { MongoClient } from "mongodb";

interface ServerInfo {
  db: string;
  serverVersion: string;
  host: string;
}

const store = globalThis as typeof globalThis & {
  __mongoClient?: Promise<MongoClient>;
  __mongoInfo?: Promise<ServerInfo>;
};

export function getClient(): Promise<MongoClient> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return Promise.reject(new Error("MONGODB_URI is not configured"));
  store.__mongoClient ??= MongoClient.connect(uri, {
    serverSelectionTimeoutMS: 8_000,
    connectTimeoutMS: 8_000,
    socketTimeoutMS: 45_000,
    maxPoolSize: 5,
    maxIdleTimeMS: 60_000,
    appName: "mongodb.mursal.dev",
  }).catch((err: unknown) => {
    store.__mongoClient = undefined;
    throw err;
  });
  return store.__mongoClient;
}

export function getServerInfo(): Promise<ServerInfo> {
  store.__mongoInfo ??= getClient()
    .then(async (client) => {
      const db = client.db().databaseName;
      const info = await client.db(db).command({ buildInfo: 1 }, { timeoutMS: 8_000 });
      const host = client.options.hosts[0]?.host ?? "mongodb";
      return { db, serverVersion: typeof info.version === "string" ? info.version : "unknown", host };
    })
    .catch((err: unknown) => {
      store.__mongoInfo = undefined;
      throw err;
    });
  return store.__mongoInfo;
}
