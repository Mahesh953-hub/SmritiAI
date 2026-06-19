import { describe, expect, it } from "vitest";
import { AuthError, assertInternalSessionActive, createInternalSessionToken, internalSessionTtlMs } from "../index.js";

describe("internal sessions", () => {
  it("creates a 15 minute token with a stored hash", async () => {
    const now = new Date("2026-06-19T00:00:00.000Z");
    const session = await createInternalSessionToken(now);

    expect(session.token).not.toBe(session.tokenHash);
    expect(session.expiresAt.toISOString()).toBe(new Date(now.getTime() + internalSessionTtlMs).toISOString());
    await expect(assertInternalSessionActive(session.token, { tokenHash: session.tokenHash, status: "active", expiresAt: session.expiresAt }, now)).resolves.toBeUndefined();
  });

  it("rejects expired sessions", async () => {
    const now = new Date("2026-06-19T00:00:00.000Z");
    const session = await createInternalSessionToken(now);

    await expect(
      assertInternalSessionActive(session.token, { tokenHash: session.tokenHash, status: "active", expiresAt: session.expiresAt }, new Date(session.expiresAt.getTime() + 1))
    ).rejects.toBeInstanceOf(AuthError);
  });
});
