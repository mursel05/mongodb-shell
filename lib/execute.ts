import type { AbstractCursor, AggregationCursor, Collection, Db, Document, FindCursor } from "mongodb";
import { formatValue } from "./format";
import { parseCommand, ParseError, type Call } from "./parse";
import type { Session } from "./sessions";

const BATCH_SIZE = 20;
const TO_ARRAY_LIMIT = 1_000;
const MAX_TIME_MS = 15_000;
const MAX_OUTPUT_CHARS = 512_000;

export interface ExecResult {
  ok: boolean;
  output: string;
  db: string;
}

class UsageError extends Error {}

const HELP = `Shell commands
  show dbs                      list databases
  show collections              list collections in the current database
  use <db>                      switch database
  db                            print the current database
  it                            show the next batch of results
  cls / clear                   clear the screen (Ctrl+L)

Database methods
  db.getCollectionNames()   db.getCollectionInfos()   db.stats()
  db.createCollection(name)   db.dropDatabase()   db.version()
  db.runCommand({...})   db.adminCommand({...})   db.getCollection(name)

Collection methods
  find(filter, projection)  .sort() .limit() .skip() .project() .count() .toArray() .explain()
  findOne  countDocuments  estimatedDocumentCount  distinct  aggregate([...])
  insertOne  insertMany  updateOne  updateMany  replaceOne  deleteOne  deleteMany
  findOneAndUpdate  findOneAndReplace  findOneAndDelete  bulkWrite
  createIndex  createIndexes  getIndexes  dropIndex  dropIndexes  drop  stats  renameCollection

Values support shell syntax: ObjectId(), ISODate(), NumberLong(), NumberDecimal(),
UUID(), Timestamp(), /regex/i, unquoted keys. Arbitrary JavaScript is not executed.`;

function isPlainObject(value: unknown): value is Document {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !("_bsontype" in value) && !(value instanceof Date) && !(value instanceof RegExp);
}

function doc(value: unknown, name: string, optional = false): Document | undefined {
  if (value === undefined && optional) return undefined;
  if (!isPlainObject(value)) throw new UsageError(`${name} must be a document, e.g. { field: value }`);
  return value;
}

function requiredDoc(value: unknown, name: string): Document {
  return doc(value, name) as Document;
}

function optionalDoc(value: unknown, name: string): Document {
  return doc(value, name, true) ?? {};
}

function docArray(value: unknown, name: string, max: number): Document[] {
  if (!Array.isArray(value)) throw new UsageError(`${name} must be an array`);
  if (value.length > max) throw new UsageError(`${name} can have at most ${max} items here`);
  return value.map((v, i) => requiredDoc(v, `${name}[${i}]`));
}

function str(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new UsageError(`${name} must be a non-empty string`);
  return value;
}

function num(value: unknown, name: string): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "object" && value !== null && "_bsontype" in value) {
    const n = Number(String(value));
    if (Number.isFinite(n)) return n;
  }
  throw new UsageError(`${name} must be a number`);
}

function withTime(options: Document): Document {
  const requested = typeof options.maxTimeMS === "number" ? options.maxTimeMS : MAX_TIME_MS;
  return { ...options, maxTimeMS: Math.min(requested, MAX_TIME_MS) };
}

function limitOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n… output truncated (${text.length.toLocaleString()} chars). Narrow the query with a projection or limit().`;
}

async function nextBatch(session: Session, cursor: AbstractCursor): Promise<string> {
  const docs: unknown[] = [];
  while (docs.length < BATCH_SIZE && (await cursor.hasNext())) docs.push(await cursor.next());
  const more = !cursor.closed && (await cursor.hasNext());
  if (more) {
    session.cursor = cursor;
  } else {
    session.cursor = null;
    await cursor.close();
  }
  if (docs.length === 0) return more ? "" : "no more results";
  return formatValue(docs) + (more ? `\nType "it" for more` : "");
}

async function drainToArray(cursor: AbstractCursor): Promise<string> {
  const docs: unknown[] = [];
  while (docs.length < TO_ARRAY_LIMIT && (await cursor.hasNext())) docs.push(await cursor.next());
  const truncated = await cursor.hasNext();
  await cursor.close();
  return formatValue(docs) + (truncated ? `\n… stopped at ${TO_ARRAY_LIMIT} documents. Use limit() to page through results.` : "");
}

async function replaceCursor(session: Session) {
  if (session.cursor) {
    await session.cursor.close().catch(() => undefined);
    session.cursor = null;
  }
}

async function runFind(session: Session, coll: Collection, call: Call, chain: Call[]): Promise<string> {
  const [filterArg, projectionArg, optionsArg] = call.args;
  const filter = optionalDoc(filterArg, "filter");
  const projection = doc(projectionArg, "projection", true);
  const options = optionalDoc(optionsArg, "options");
  let cursor: FindCursor = coll.find(filter, withTime({ ...options, ...(projection ? { projection } : {}) }));
  let skip = 0;
  let limit = 0;

  for (let i = 0; i < chain.length; i++) {
    const { method, args } = chain[i];
    const isLast = i === chain.length - 1;
    switch (method) {
      case "sort":
        cursor = cursor.sort(requiredDoc(args[0], "sort"));
        break;
      case "limit":
        limit = num(args[0], "limit");
        cursor = cursor.limit(limit);
        break;
      case "skip":
        skip = num(args[0], "skip");
        cursor = cursor.skip(skip);
        break;
      case "project":
      case "projection":
        cursor = cursor.project(requiredDoc(args[0], "projection"));
        break;
      case "hint":
        cursor = cursor.hint(typeof args[0] === "string" ? args[0] : requiredDoc(args[0], "hint"));
        break;
      case "collation":
        cursor = cursor.collation(requiredDoc(args[0], "collation") as never);
        break;
      case "comment":
        cursor = cursor.comment(str(args[0], "comment"));
        break;
      case "maxTimeMS":
        cursor = cursor.maxTimeMS(Math.min(num(args[0], "maxTimeMS"), MAX_TIME_MS));
        break;
      case "batchSize":
      case "pretty":
        break;
      case "toArray":
        if (!isLast) throw new UsageError("toArray() must be the last call");
        return drainToArray(cursor);
      case "count":
      case "size":
      case "itcount": {
        if (!isLast) throw new UsageError(`${method}() must be the last call`);
        await cursor.close();
        const applySkipLimit = method !== "count" || args[0] === true;
        const count = await coll.countDocuments(filter, {
          maxTimeMS: MAX_TIME_MS,
          ...(applySkipLimit && skip ? { skip } : {}),
          ...(applySkipLimit && limit ? { limit: Math.abs(limit) } : {}),
        });
        return String(count);
      }
      case "explain": {
        if (!isLast) throw new UsageError("explain() must be the last call");
        const verbosity = typeof args[0] === "string" ? args[0] : "queryPlanner";
        return formatValue(await cursor.explain(verbosity as never));
      }
      default:
        await cursor.close();
        throw new UsageError(`Unsupported cursor method "${method}()"`);
    }
  }

  return nextBatch(session, cursor);
}

async function runAggregate(session: Session, coll: Collection, call: Call, chain: Call[]): Promise<string> {
  const [first, second] = call.args;
  const pipeline = Array.isArray(first) ? docArray(first, "pipeline", 200) : docArray(call.args, "pipeline", 200);
  const options = Array.isArray(first) ? optionalDoc(second, "options") : {};
  const cursor: AggregationCursor = coll.aggregate(pipeline, withTime(options));

  for (let i = 0; i < chain.length; i++) {
    const { method, args } = chain[i];
    const isLast = i === chain.length - 1;
    if (method === "pretty" || method === "batchSize") continue;
    if (method === "toArray" && isLast) return drainToArray(cursor);
    if (method === "explain" && isLast) {
      return formatValue(await cursor.explain((typeof args[0] === "string" ? args[0] : "queryPlanner") as never));
    }
    if (method === "itcount" && isLast) {
      let n = 0;
      while (n < 100_000 && (await cursor.hasNext())) {
        await cursor.next();
        n++;
      }
      await cursor.close();
      return String(n);
    }
    await cursor.close();
    throw new UsageError(`Unsupported aggregation cursor method "${method}()"`);
  }

  return nextBatch(session, cursor);
}

async function runCollection(session: Session, database: Db, name: string, call: Call, chain: Call[]): Promise<string> {
  const coll = database.collection(name);
  const a = call.args;
  const noChain = () => {
    if (chain.length > 0 && !(chain.length === 1 && chain[0].method === "pretty")) {
      throw new UsageError(`${call.method}() cannot be chained`);
    }
  };

  switch (call.method) {
    case "find":
      await replaceCursor(session);
      return runFind(session, coll, call, chain);
    case "aggregate":
      await replaceCursor(session);
      return runAggregate(session, coll, call, chain);
  }

  noChain();

  switch (call.method) {
    case "findOne": {
      const projection = doc(a[1], "projection", true);
      const result = await coll.findOne(optionalDoc(a[0], "filter"), withTime({ ...optionalDoc(a[2], "options"), ...(projection ? { projection } : {}) }));
      return formatValue(result);
    }
    case "countDocuments":
    case "count":
      return String(await coll.countDocuments(optionalDoc(a[0], "filter"), withTime(optionalDoc(a[1], "options"))));
    case "estimatedDocumentCount":
      return String(await coll.estimatedDocumentCount(withTime(optionalDoc(a[0], "options"))));
    case "distinct": {
      const values = await coll.distinct(str(a[0], "field"), optionalDoc(a[1], "filter"), withTime(optionalDoc(a[2], "options")));
      return formatValue(values.slice(0, TO_ARRAY_LIMIT)) + (values.length > TO_ARRAY_LIMIT ? `\n… ${values.length - TO_ARRAY_LIMIT} more values` : "");
    }
    case "insertOne":
      return formatValue(await coll.insertOne(requiredDoc(a[0], "document"), optionalDoc(a[1], "options")));
    case "insertMany":
      return formatValue(await coll.insertMany(docArray(a[0], "documents", 1_000), optionalDoc(a[1], "options")));
    case "updateOne":
    case "updateMany": {
      const update = Array.isArray(a[1]) ? docArray(a[1], "update pipeline", 100) : requiredDoc(a[1], "update");
      const filter = requiredDoc(a[0], "filter");
      const options = optionalDoc(a[2], "options");
      const result = call.method === "updateOne" ? await coll.updateOne(filter, update, options) : await coll.updateMany(filter, update, options);
      return formatValue(result);
    }
    case "replaceOne":
      return formatValue(await coll.replaceOne(requiredDoc(a[0], "filter"), requiredDoc(a[1], "replacement"), optionalDoc(a[2], "options")));
    case "deleteOne":
      return formatValue(await coll.deleteOne(requiredDoc(a[0], "filter"), optionalDoc(a[1], "options")));
    case "deleteMany":
      return formatValue(await coll.deleteMany(requiredDoc(a[0], "filter"), optionalDoc(a[1], "options")));
    case "findOneAndUpdate": {
      const update = Array.isArray(a[1]) ? docArray(a[1], "update pipeline", 100) : requiredDoc(a[1], "update");
      return formatValue(await coll.findOneAndUpdate(requiredDoc(a[0], "filter"), update, withTime(optionalDoc(a[2], "options"))));
    }
    case "findOneAndReplace":
      return formatValue(await coll.findOneAndReplace(requiredDoc(a[0], "filter"), requiredDoc(a[1], "replacement"), withTime(optionalDoc(a[2], "options"))));
    case "findOneAndDelete":
      return formatValue(await coll.findOneAndDelete(requiredDoc(a[0], "filter"), withTime(optionalDoc(a[1], "options"))));
    case "bulkWrite":
      return formatValue(await coll.bulkWrite(docArray(a[0], "operations", 1_000) as never, optionalDoc(a[1], "options")));
    case "createIndex":
      return formatValue(await coll.createIndex(requiredDoc(a[0], "keys"), optionalDoc(a[1], "options")));
    case "createIndexes":
      return formatValue(await coll.createIndexes(docArray(a[0], "indexSpecs", 64).map((key) => ({ key })) as never, optionalDoc(a[1], "options")));
    case "getIndexes":
    case "indexes":
      return formatValue(await coll.indexes());
    case "dropIndex":
      return formatValue(await coll.dropIndex(typeof a[0] === "string" ? a[0] : (requiredDoc(a[0], "index") as never)));
    case "dropIndexes":
      return formatValue(await coll.dropIndexes());
    case "drop":
      return formatValue(await coll.drop());
    case "renameCollection":
      await coll.rename(str(a[0], "new name"), optionalDoc(a[1], "options"));
      return formatValue({ ok: 1 });
    case "stats":
      return formatValue(await database.command({ collStats: name, ...(a[0] !== undefined ? { scale: num(a[0], "scale") } : {}) }, { timeoutMS: MAX_TIME_MS }));
    default:
      throw new UsageError(`Unsupported collection method "${call.method}()". Type "help" for the list`);
  }
}

async function runDb(session: Session, database: Db, call: Call): Promise<string> {
  const a = call.args;
  switch (call.method) {
    case "getName":
      return database.databaseName;
    case "version":
      return session.serverVersion;
    case "getCollectionNames": {
      const names = (await database.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).sort();
      return formatValue(names);
    }
    case "getCollectionInfos":
    case "listCollections":
      return formatValue(await database.listCollections(optionalDoc(a[0], "filter")).toArray());
    case "stats":
      return formatValue(await database.command({ dbStats: 1, ...(a[0] !== undefined ? { scale: num(a[0], "scale") } : {}) }, { timeoutMS: MAX_TIME_MS }));
    case "createCollection":
      await database.createCollection(str(a[0], "name"), optionalDoc(a[1], "options"));
      return formatValue({ ok: 1 });
    case "dropDatabase":
      return formatValue({ ok: (await database.dropDatabase()) ? 1 : 0, dropped: database.databaseName });
    case "runCommand":
      return formatValue(await database.command(typeof a[0] === "string" ? { [a[0]]: 1 } : requiredDoc(a[0], "command"), { timeoutMS: MAX_TIME_MS }));
    case "adminCommand":
      return formatValue(await session.client.db("admin").command(typeof a[0] === "string" ? { [a[0]]: 1 } : requiredDoc(a[0], "command"), { timeoutMS: MAX_TIME_MS }));
    case "serverStatus":
      return formatValue(await session.client.db("admin").command({ serverStatus: 1 }, { timeoutMS: MAX_TIME_MS }));
    default:
      throw new UsageError(`Unsupported database method "db.${call.method}()". Type "help" for the list`);
  }
}

function describeError(err: unknown): string {
  if (err instanceof ParseError) return `SyntaxError: ${err.message}`;
  if (err instanceof UsageError) return `TypeError: ${err.message}`;
  if (err instanceof Error) {
    const name = err.name && err.name !== "Error" ? err.name : "Error";
    const code = (err as { codeName?: string }).codeName;
    return `${name}${code ? `[${code}]` : ""}: ${err.message}`;
  }
  return `Error: ${String(err)}`;
}

export async function execute(session: Session, input: string): Promise<ExecResult> {
  try {
    const command = parseCommand(input);
    const database = session.client.db(session.db);
    let output: string;

    switch (command.kind) {
      case "help":
        output = HELP;
        break;
      case "currentDb":
        output = session.db;
        break;
      case "use":
        await replaceCursor(session);
        session.db = command.db;
        output = `switched to db ${command.db}`;
        break;
      case "it":
        output = session.cursor ? await nextBatch(session, session.cursor) : "no cursor";
        break;
      case "showDbs": {
        const { databases } = await session.client.db("admin").admin().listDatabases({ nameOnly: false });
        const width = Math.max(0, ...databases.map((d) => d.name.length));
        output = databases
          .sort((x, y) => x.name.localeCompare(y.name))
          .map((d) => `${d.name.padEnd(width + 2)}${formatSize(Number(d.sizeOnDisk ?? 0))}`)
          .join("\n");
        break;
      }
      case "showCollections": {
        const names = (await database.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).sort();
        output = names.join("\n");
        break;
      }
      case "dbMethod":
        output = await runDb(session, database, command.call);
        break;
      case "collection":
        output = await runCollection(session, database, command.collection, command.call, command.chain);
        break;
    }

    return { ok: true, output: limitOutput(output), db: session.db };
  } catch (err) {
    return { ok: false, output: describeError(err), db: session.db };
  }
}

function formatSize(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`;
}
