import { describe, expect, it } from "vitest";
import { memories } from "../schema.js";

describe("memory schema", () => {
  it("stores encrypted payloads and vector pointers without a raw text column", () => {
    const columns = Object.keys(memories);

    expect(columns).toContain("encryptedPayload");
    expect(columns).toContain("vectorId");
    expect(columns).not.toContain("text");
    expect(columns).not.toContain("rawText");
  });
});
