import { describe, expect, it } from "vitest";
import { isSafeMcpUrl } from "../mcp-url-safety.js";

describe("isSafeMcpUrl", () => {
  it.each([
    "http://mcp.example.com",
    "ftp://mcp.example.com",
    "https://localhost:3000",
    "https://api.localhost",
    "https://10.0.0.1",
    "https://172.16.0.1",
    "https://172.31.255.255",
    "https://192.168.1.1",
    "https://127.0.0.1",
    "https://0.0.0.0",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]",
    "https://[fc00::1]",
    "https://[fe80::1]",
    "https://[::ffff:127.0.0.1]",
    "https://999.999.999.999",
    "https://256.0.0.1",
    "not a URL"
  ])("rejects unsafe URL %s", (url) => {
    expect(isSafeMcpUrl(url)).toBe(false);
  });

  it("allows a normal public HTTPS URL", () => {
    expect(isSafeMcpUrl("https://mcp.example.com/tools")).toBe(true);
  });
});
