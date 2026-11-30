import { describe, expect, it } from "vitest";
import { call, createArtifact, createToken, createWorkspace, json, signup } from "./helpers";

// 1x1 transparent PNG.
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="),
  (ch) => ch.charCodeAt(0),
);

async function setup() {
  const owner = await signup("Hoang");
  const ws = await createWorkspace(owner);
  const { secret } = await createToken(owner, ws.slug);
  const artifact = await createArtifact(secret, ws.slug, "Images", "# Images\n");
  return { owner, ws, agent: secret, artifact };
}

describe("R2 image pipeline", () => {
  it("uploads a sniffed PNG to R2 and serves it with CSP sandbox + immutable caching", async () => {
    const { owner, ws, agent, artifact } = await setup();
    const form = new FormData();
    form.append("file", new Blob([PNG], { type: "image/svg+xml" }), "diagram.png");
    form.append("altText", "Architecture");
    const upload = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/assets`, {
      method: "POST",
      auth: agent,
      body: form,
    });
    expect(upload.status).toBe(201);
    const body = await json<{ asset: { id: string; url: string; contentType: string }; markdown: string }>(upload);
    expect(body.asset.contentType).toBe("image/png");
    expect(body.markdown).toBe(`![Architecture](/v1/assets/${body.asset.id})`);

    const first = await call(body.asset.url, { auth: owner.cookie });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("content-security-policy")).toContain("sandbox");
    expect(first.headers.get("x-content-type-options")).toBe("nosniff");
    expect(first.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(PNG);

    // Private artifact assets are hidden from anonymous callers.
    expect((await call(body.asset.url)).status).toBe(404);
  });

  it("rejects non-raster uploads such as SVG", async () => {
    const { ws, agent, artifact } = await setup();
    const res = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/assets`, {
      method: "POST",
      auth: agent,
      headers: { "content-type": "image/svg+xml" },
      body: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    });
    expect(res.status).toBe(415);
  });
});
