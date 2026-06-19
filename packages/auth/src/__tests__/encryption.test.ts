import { describe, expect, it } from "vitest";
import { decryptForUser, encryptForUser, parseEncryptedPayload, serializeEncryptedPayload } from "../encryption.js";

describe("user encryption", () => {
  it("round-trips payloads with a per-user derived key", async () => {
    const encrypted = await encryptForUser({ masterSecret: "master-secret", userId: "user-1", plaintext: "secret value" });
    const serialized = serializeEncryptedPayload(encrypted);
    const decrypted = await decryptForUser({ masterSecret: "master-secret", userId: "user-1", payload: parseEncryptedPayload(serialized) });

    expect(decrypted).toBe("secret value");
    expect(serialized).not.toContain("secret value");
  });

  it("does not decrypt with another user's derived key", async () => {
    const encrypted = await encryptForUser({ masterSecret: "master-secret", userId: "user-1", plaintext: "secret value" });

    await expect(
      decryptForUser({ masterSecret: "master-secret", userId: "user-2", payload: encrypted })
    ).rejects.toThrow();
  });
});
