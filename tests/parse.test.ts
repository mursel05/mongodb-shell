import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { parseCommand, ParseError } from "@/lib/parse";

describe("parseCommand", () => {
  it("parses shell keywords", () => {
    expect(parseCommand("show dbs")).toEqual({ kind: "showDbs" });
    expect(parseCommand("show collections;")).toEqual({ kind: "showCollections" });
    expect(parseCommand("use shop")).toEqual({ kind: "use", db: "shop" });
    expect(parseCommand("it")).toEqual({ kind: "it" });
    expect(parseCommand("db")).toEqual({ kind: "currentDb" });
  });

  it("parses find with chain and BSON helpers", () => {
    const cmd = parseCommand(`db.users.find({ _id: ObjectId('507f1f77bcf86cd799439011'), name: /a(b)c/i }, {name:1}).sort({ age: -1 }).limit(5)`);
    expect(cmd.kind).toBe("collection");
    if (cmd.kind !== "collection") return;
    expect(cmd.collection).toBe("users");
    expect(cmd.call.method).toBe("find");
    const filter = cmd.call.args[0] as { _id: ObjectId; name: RegExp };
    expect(filter._id).toBeInstanceOf(ObjectId);
    expect(filter.name.source).toBe("a(b)c");
    expect(cmd.chain.map((c) => c.method)).toEqual(["sort", "limit"]);
  });

  it("handles dotted, bracket and getCollection names", () => {
    const a = parseCommand("db.system.profile.find()");
    const b = parseCommand("db['my coll'].countDocuments({})");
    const c = parseCommand(`db.getCollection("x-y").findOne()`);
    expect(a.kind === "collection" && a.collection).toBe("system.profile");
    expect(b.kind === "collection" && b.collection).toBe("my coll");
    expect(c.kind === "collection" && c.collection).toBe("x-y");
  });

  it("handles strings containing parens and multi-line input", () => {
    const cmd = parseCommand(`db.notes.insertOne({\n  text: "smile :) (really)",\n})`);
    expect(cmd.kind === "collection" && cmd.call.args[0]).toEqual({ text: "smile :) (really)" });
  });

  it("parses db methods", () => {
    expect(parseCommand("db.runCommand({ ping: 1 })")).toEqual({ kind: "dbMethod", call: { method: "runCommand", args: [{ ping: 1 }] } });
  });

  it("never executes arbitrary JavaScript", () => {
    expect(() => parseCommand("db.users.find(process.exit(1))")).toThrow(ParseError);
    expect(() => parseCommand("db.users.find((() => require('fs'))())")).toThrow(ParseError);
    expect(() => parseCommand("db.users.find({ $where: this.constructor })")).toThrow(ParseError);
    expect(() => parseCommand("require('child_process')")).toThrow(ParseError);
    expect(() => parseCommand("db.users.find({}); process.exit()")).toThrow(ParseError);
  });

  it("rejects malformed input", () => {
    expect(() => parseCommand("db.users.find({")).toThrow(ParseError);
    expect(() => parseCommand("db.users")).toThrow(ParseError);
    expect(() => parseCommand("use bad/name")).toThrow(ParseError);
  });
});
