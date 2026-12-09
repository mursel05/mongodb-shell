import { describe, expect, it } from "vitest";
import { seal, unseal, type SessionState } from "@/lib/session-cookie";

const state: SessionState = { v: 1, uri: "mongodb://u:p@h.example.com/db", db: "db", display: "mongodb://u:****@h.example.com/db", serverVersion: "8.0.0", more: null, exp: Date.now() + 60_000 };

describe("session cookie", () => {
  it("round-trips and hides the URI", () => {
    const token = seal(state);
    expect(token).not.toContain("h.example.com");
    expect(unseal(token)).toEqual(state);
  });

  it("rejects tampered and expired tokens", () => {
    const token = seal(state);
    const tampered = token.slice(0, -2) + (token.endsWith("A") ? "BB" : "AA");
    expect(unseal(tampered)).toBeNull();
    expect(unseal(seal({ ...state, exp: Date.now() - 1 }))).toBeNull();
    expect(unseal("garbage")).toBeNull();
  });
});
