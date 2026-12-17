import { describe, expect, it } from "vitest";
import type { MongoClient } from "mongodb";
import { execute, type ShellContext } from "@/lib/execute";

function ctx(): ShellContext {
  const fail = () => {
    throw new Error("database should not be called");
  };
  const db = { command: fail, databaseName: "x" };
  return { client: { db: () => db } as unknown as MongoClient, db: "x", serverVersion: "8.0.0", more: null };
}

describe("blocked admin commands", () => {
  it.each([
    "db.runCommand({ createUser: 'a', pwd: 'b', roles: [] })",
    "db.adminCommand({ updateUser: 'shell', pwd: 'x' })",
    "db.runCommand({ dropUser: 'shell' })",
    "db.adminCommand({ grantRolesToUser: 'shell', roles: ['root'] })",
    "db.adminCommand({ createRole: 'r', privileges: [], roles: [] })",
    "db.adminCommand('shutdown')",
    "db.adminCommand({ ShutDown: 1 })",
    "db.adminCommand({ replSetReconfig: {} })",
  ])("refuses %s", async (command) => {
    const result = await execute(ctx(), command);
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/disabled here/);
  });
});
