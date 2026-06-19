import { describe, expect, it } from "vitest";
import { AuthError, verifyIdentity } from "../index.js";

describe("identity verification", () => {
  it("allows a dev identity only outside production when no token is present", async () => {
    const identity = await verifyIdentity(null, {
      allowDevFallback: true,
      devUserId: "dev-user",
      nodeEnv: "development"
    });

    expect(identity).toMatchObject({ provider: "dev", subject: "dev-user" });
  });

  it("rejects missing production auth", async () => {
    await expect(
      verifyIdentity(null, { allowDevFallback: true, devUserId: "dev-user", nodeEnv: "production" })
    ).rejects.toBeInstanceOf(AuthError);
  });
});
