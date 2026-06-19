import { bytesToArrayBuffer, bytesToBase64Url, randomBase64Url, utf8ToBytes } from "./encoding.js";
import { AuthError } from "./errors.js";

export const internalSessionTtlMs = 15 * 60 * 1000;

export interface InternalSessionToken {
  token: string;
  tokenHash: string;
  expiresAt: Date;
}

export interface PersistedInternalSession {
  tokenHash: string;
  status: "active" | "revoked" | "expired";
  expiresAt: Date;
}

export async function createInternalSessionToken(now: Date = new Date()): Promise<InternalSessionToken> {
  const token = randomBase64Url(32);
  return {
    token,
    tokenHash: await hashSessionToken(token),
    expiresAt: new Date(now.getTime() + internalSessionTtlMs)
  };
}

export async function hashSessionToken(token: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytesToArrayBuffer(utf8ToBytes(token)));
  return bytesToBase64Url(new Uint8Array(hash));
}

export async function assertInternalSessionActive(token: string, session: PersistedInternalSession, now: Date = new Date()): Promise<void> {
  const tokenHash = await hashSessionToken(token);

  if (tokenHash !== session.tokenHash) {
    throw new AuthError("AUTH_INVALID", "The session token is invalid.");
  }

  if (session.status !== "active" || session.expiresAt.getTime() <= now.getTime()) {
    throw new AuthError("AUTH_EXPIRED", "The session has expired. Sign in again.");
  }
}
