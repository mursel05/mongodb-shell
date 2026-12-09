import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export interface SessionState {
  v: 1;
  uri: string;
  db: string;
  display: string;
  serverVersion: string;
  more: string | null;
  exp: number;
}

export const SESSION_TTL_SECONDS = 6 * 60 * 60;
export const MAX_COOKIE_CHARS = 3800;

function key(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET must be set (at least 32 characters)");
    return createHash("sha256").update("dev-only-insecure-secret").digest();
  }
  return createHash("sha256").update(secret).digest();
}

export function seal(state: SessionState): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal(token: string | undefined): SessionState | null {
  if (!token) return null;
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const json = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    const state = JSON.parse(json) as SessionState;
    if (state.v !== 1 || typeof state.uri !== "string" || state.exp < Date.now()) return null;
    return state;
  } catch {
    return null;
  }
}
