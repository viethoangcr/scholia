import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("scholia-api", () => {
  it("returns ok from /health", async () => {
    const res = await exports.default.fetch("http://example.com/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "scholia-api" });
  });

  it("allows configured CORS origin and blocks unknown origins", async () => {
    const allowed = await exports.default.fetch("http://example.com/health", {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");

    const blocked = await exports.default.fetch("http://example.com/health", {
      headers: { Origin: "https://evil.example" },
    });
    expect(blocked.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("returns 404 JSON on unknown routes", async () => {
    const res = await exports.default.fetch("http://example.com/does-not-exist");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});
