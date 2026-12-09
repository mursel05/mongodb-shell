import parseShellValue from "mongodb-query-parser";

export class ParseError extends Error {}

export interface Call {
  method: string;
  args: unknown[];
}

export type Command =
  | { kind: "help" }
  | { kind: "showDbs" }
  | { kind: "showCollections" }
  | { kind: "use"; db: string }
  | { kind: "it" }
  | { kind: "currentDb" }
  | { kind: "dbMethod"; call: Call }
  | { kind: "collection"; collection: string; call: Call; chain: Call[] };

type Segment = { type: "prop"; name: string } | { type: "call"; name: string; argsSource: string };

const MAX_INPUT = 200_000;
const DB_NAME = /^[^\s/\\."$*<>:|?]{1,63}$/;
const IDENT_CHAR = /[A-Za-z0-9_$\-]/;
const REGEX_PRECEDERS = new Set(["(", ",", ":", "[", "{", "=", "!", "&", "|", "?", ";"]);

export function isValidDbName(name: string): boolean {
  return DB_NAME.test(name);
}

export function parseCommand(rawInput: string): Command {
  if (rawInput.length > MAX_INPUT) throw new ParseError("Command is too long");
  const input = rawInput.trim().replace(/;+\s*$/, "").trim();
  if (!input) throw new ParseError("Empty command");

  const words = input.split(/\s+/);
  const head = words[0];

  if (head === "help" && words.length === 1) return { kind: "help" };
  if (head === "it" && words.length === 1) return { kind: "it" };
  if (input === "db") return { kind: "currentDb" };
  if (head === "show" && words.length === 2) {
    if (words[1] === "dbs" || words[1] === "databases") return { kind: "showDbs" };
    if (words[1] === "collections" || words[1] === "tables") return { kind: "showCollections" };
    throw new ParseError(`Unknown show target "${words[1]}". Try "show dbs" or "show collections"`);
  }
  if (head === "use") {
    if (words.length !== 2 || !DB_NAME.test(words[1])) throw new ParseError("Usage: use <database>");
    return { kind: "use", db: words[1] };
  }

  if (!input.startsWith("db")) {
    throw new ParseError(`Unrecognized command. Commands start with "db.", "show", "use", "it" or "help"`);
  }

  return interpret(scan(input));
}

function scan(input: string): Segment[] {
  let pos = 2;
  const segments: Segment[] = [];
  const skipWs = () => {
    while (pos < input.length && /\s/.test(input[pos])) pos++;
  };

  skipWs();
  while (pos < input.length) {
    const ch = input[pos];
    if (ch === ".") {
      pos++;
      skipWs();
      const start = pos;
      while (pos < input.length && IDENT_CHAR.test(input[pos])) pos++;
      const name = input.slice(start, pos);
      if (!name) throw new ParseError(`Expected a name at position ${start + 1}`);
      skipWs();
      if (input[pos] === "(") {
        const end = findClosing(input, pos, "(", ")");
        segments.push({ type: "call", name, argsSource: input.slice(pos + 1, end) });
        pos = end + 1;
      } else {
        segments.push({ type: "prop", name });
      }
    } else if (ch === "[") {
      const end = findClosing(input, pos, "[", "]");
      const value = parseShellValue(input.slice(pos + 1, end).trim()) as unknown;
      if (typeof value !== "string" || !value) throw new ParseError("Collection names in [...] must be strings");
      segments.push({ type: "prop", name: value });
      pos = end + 1;
    } else {
      throw new ParseError(`Unexpected "${ch}" at position ${pos + 1}`);
    }
    skipWs();
  }
  return segments;
}

function findClosing(input: string, openPos: number, open: string, close: string): number {
  let depth = 0;
  let lastSignificant = "";
  for (let i = openPos; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(input, i, ch);
      lastSignificant = ch;
      continue;
    }
    if (ch === "/" && REGEX_PRECEDERS.has(lastSignificant)) {
      i = skipRegex(input, i);
      lastSignificant = "/";
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
    if (!/\s/.test(ch)) lastSignificant = ch;
  }
  throw new ParseError(`Missing closing "${close}"`);
}

function skipString(input: string, start: number, quote: string): number {
  for (let i = start + 1; i < input.length; i++) {
    if (input[i] === "\\") {
      i++;
      continue;
    }
    if (input[i] === quote) return i;
  }
  throw new ParseError("Unterminated string");
}

function skipRegex(input: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < input.length; i++) {
    const ch = input[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      let j = i + 1;
      while (j < input.length && /[a-z]/i.test(input[j])) j++;
      return j - 1;
    } else if (ch === "\n") break;
  }
  throw new ParseError("Unterminated regular expression");
}

export function parseArgs(source: string): unknown[] {
  const trimmed = source.trim();
  if (!trimmed) return [];
  let value: unknown;
  try {
    value = parseShellValue(`[${trimmed}]`);
  } catch (err) {
    throw new ParseError(`Could not parse arguments: ${(err as Error).message}`);
  }
  if (!Array.isArray(value)) {
    throw new ParseError("Could not parse arguments. Only literal values and BSON helpers like ObjectId() and ISODate() are supported");
  }
  return value;
}

function toCall(segment: Extract<Segment, { type: "call" }>): Call {
  return { method: segment.name, args: parseArgs(segment.argsSource) };
}

function interpret(segments: Segment[]): Command {
  if (segments.length === 0) return { kind: "currentDb" };

  const [first, ...rest] = segments;

  if (first.type === "call") {
    const call = toCall(first);
    if (call.method === "getCollection") {
      const name = call.args[0];
      if (typeof name !== "string" || !name) throw new ParseError("getCollection() needs a collection name");
      return collectionCommand(name, rest);
    }
    if (rest.length > 0) throw new ParseError(`db.${call.method}() cannot be chained`);
    return { kind: "dbMethod", call };
  }

  const nameParts: string[] = [];
  let index = 0;
  while (index < segments.length && segments[index].type === "prop") {
    nameParts.push((segments[index] as Extract<Segment, { type: "prop" }>).name);
    index++;
  }
  if (index === segments.length) {
    throw new ParseError(`Call a method on the collection, e.g. db.${nameParts.join(".")}.find()`);
  }
  return collectionCommand(nameParts.join("."), segments.slice(index));
}

function collectionCommand(collection: string, segments: Segment[]): Command {
  if (segments.length === 0) throw new ParseError(`Call a method on the collection, e.g. db.${collection}.find()`);
  const calls = segments.map((segment) => {
    if (segment.type !== "call") throw new ParseError(`Unexpected property "${segment.name}"`);
    return toCall(segment);
  });
  const [call, ...chain] = calls;
  return { kind: "collection", collection, call, chain };
}
