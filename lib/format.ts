const INLINE_WIDTH = 72;
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

interface BsonLike {
  _bsontype: string;
  toHexString?: () => string;
  toString: (radix?: number) => string;
  toJSON?: () => unknown;
}

export function formatValue(value: unknown, indent = 0): string {
  return render(value, indent, new WeakSet());
}

function quote(str: string): string {
  return `'${str.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}'`;
}

function formatKey(key: string): string {
  return IDENT.test(key) ? key : quote(key);
}

function renderBson(value: BsonLike): string {
  switch (value._bsontype) {
    case "ObjectId":
    case "ObjectID":
      return `ObjectId('${value.toHexString?.() ?? value.toString()}')`;
    case "Long":
      return `Long('${value.toString()}')`;
    case "Int32":
    case "Double":
      return String(Number(value.toString()));
    case "Decimal128":
      return `Decimal128('${value.toString()}')`;
    case "Binary": {
      const bin = value as unknown as { sub_type: number; toString: (enc: string) => string; toUUID?: () => { toHexString: (dashes: boolean) => string } };
      if (bin.sub_type === 4 && bin.toUUID) return `UUID('${bin.toUUID().toHexString(true)}')`;
      return `Binary.createFromBase64('${bin.toString("base64")}', ${bin.sub_type})`;
    }
    case "Timestamp": {
      const ts = value as unknown as { t: number; i: number };
      return `Timestamp({ t: ${ts.t}, i: ${ts.i} })`;
    }
    case "MinKey":
      return "MinKey()";
    case "MaxKey":
      return "MaxKey()";
    case "BSONRegExp": {
      const re = value as unknown as { pattern: string; options: string };
      return `/${re.pattern}/${re.options}`;
    }
    case "Code": {
      const code = value as unknown as { code: string };
      return `Code(${quote(code.code)})`;
    }
    case "DBRef": {
      const ref = value as unknown as { collection: string; oid: unknown; db?: string };
      return `DBRef(${quote(ref.collection)}, ${render(ref.oid, 0, new WeakSet())}${ref.db ? `, ${quote(ref.db)}` : ""})`;
    }
    case "BSONSymbol":
      return quote(value.toString());
    default:
      return `${value._bsontype}(${quote(value.toString())})`;
  }
}

function render(value: unknown, indent: number, seen: WeakSet<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  switch (typeof value) {
    case "string":
      return quote(value);
    case "number":
      return Object.is(value, -0) ? "-0" : String(value);
    case "bigint":
      return `Long('${value.toString()}')`;
    case "boolean":
      return String(value);
    case "function":
    case "symbol":
      return String(value);
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : `ISODate('${value.toISOString()}')`;
  }
  if (value instanceof RegExp) return value.toString();

  const obj = value as object;
  if ("_bsontype" in obj && typeof (obj as BsonLike)._bsontype === "string") return renderBson(obj as BsonLike);

  if (seen.has(obj)) return "[Circular]";
  seen.add(obj);

  const pad = " ".repeat(indent + 2);
  const closePad = " ".repeat(indent);

  let out: string;
  if (Array.isArray(obj)) {
    if (obj.length === 0) out = "[]";
    else {
      const items = obj.map((item) => render(item, indent + 2, seen));
      const inline = `[ ${items.join(", ")} ]`;
      out = fitsInline(inline, items) ? inline : `[\n${items.map((i) => pad + i).join(",\n")}\n${closePad}]`;
    }
  } else {
    const entries = Object.entries(obj);
    if (entries.length === 0) out = "{}";
    else {
      const items = entries.map(([k, v]) => `${formatKey(k)}: ${render(v, indent + 2, seen)}`);
      const inline = `{ ${items.join(", ")} }`;
      out = fitsInline(inline, items) ? inline : `{\n${items.map((i) => pad + i).join(",\n")}\n${closePad}}`;
    }
  }

  seen.delete(obj);
  return out;
}

function fitsInline(inline: string, items: string[]): boolean {
  return inline.length <= INLINE_WIDTH && items.every((i) => !i.includes("\n"));
}
