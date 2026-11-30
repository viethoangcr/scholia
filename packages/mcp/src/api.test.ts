import { describe, expect, it } from "vitest";
import { ScholiaApiError, text } from "./api.js";

describe("mcp api helpers", () => {
  it("wraps strings and objects into MCP text content", () => {
    expect(text("ok")).toEqual({ content: [{ type: "text", text: "ok" }] });
    expect(text({ a: 1 })).toEqual({ content: [{ type: "text", text: '{\n  "a": 1\n}' }] });
  });

  it("formats ScholiaApiError with status and body", () => {
    const err = new ScholiaApiError(404, "not_found");
    expect(err.name).toBe("ScholiaApiError");
    expect(err.status).toBe(404);
    expect(err.message).toBe("Scholia API 404: not_found");
  });
});
