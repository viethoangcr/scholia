import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { sessionSameSite } from "../src/auth";
import type { ArtifactCoordinator } from "../src/coordinator";
import type { Env } from "../src/env";
import {
  BASE,
  call,
  comment,
  createArtifact,
  createToken,
  createWorkspace,
  json,
  readArtifact,
  signup,
} from "./helpers";

const DOC = "# Spec\n\n## 1. Intro\nFast reads.\n\n## 2. Data\nImages live in object storage.\n";

async function setup() {
  const owner = await signup("Hoang");
  const ws = await createWorkspace(owner);
  const { secret } = await createToken(owner, ws.slug);
  const artifact = await createArtifact(secret, ws.slug, "Spec", DOC);
  const patch = async (baseSeq: number, search: string, content: string) =>
    json(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
        method: "PATCH",
        auth: secret,
        body: JSON.stringify({ baseSeq, operations: [{ op: "replace_text", search, content }] }),
      }),
    );
  const stub = (env as unknown as Env).ARTIFACT_COORDINATOR.getByName(artifact.id);
  return { owner, ws, agent: secret, artifact, patch, stub };
}

describe("revision archival to R2 (Phase 2)", () => {
  it("tiers non-head snapshots to gzipped R2 objects and still serves them with diffs", async () => {
    const { owner, ws, artifact, patch, stub } = await setup();
    await patch(1, "Fast reads.", "Very fast reads.");
    await patch(2, "object storage", "R2");
    expect(await stub.archiveRevisions(Date.now() + 1000)).toEqual({ archived: [1, 2] });

    const blobs = await runInDurableObject(stub, (_instance: ArtifactCoordinator, state) =>
      state.storage.sql.exec<{ seq: number }>("SELECT seq FROM revision_blobs").toArray(),
    );
    expect(blobs.map((b) => b.seq)).toEqual([3]);

    const list = await json<{ revisions: { seq: number; storageTier: string }[] }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions`, { auth: owner.cookie }),
    );
    expect(list.revisions.map((r) => [r.seq, r.storageTier])).toEqual([
      [3, "do_sqlite"],
      [2, "r2"],
      [1, "r2"],
    ]);
    const object = await (env as unknown as Env).ASSETS_BUCKET.head(
      `revisions/${artifact.workspaceId}/${artifact.id}/2.md.gz`,
    );
    expect(object?.httpMetadata?.contentEncoding).toBe("gzip");

    const rev = await json<{ revision: { markdownSnapshot: string; unifiedDiff: string } }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions?seq=2`, { auth: owner.cookie }),
    );
    expect(rev.revision.markdownSnapshot).toContain("Very fast reads.");
    expect(rev.revision.unifiedDiff).toContain("+Very fast reads.");

    // A stale patch based on an archived seq still gets conflict detection from the R2 snapshot.
    const conflict = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ baseSeq: 2, operations: [{ op: "replace_text", search: "R2", content: "S3" }] }),
    });
    expect(conflict.status).toBe(409);
  });

  it("schedules the archival alarm after commits", async () => {
    const { patch, stub } = await setup();
    await patch(1, "Fast reads.", "Quick reads.");
    const alarm = await runInDurableObject(stub, (_i: ArtifactCoordinator, state) => state.storage.getAlarm());
    expect(alarm).toBeGreaterThan(Date.now() + 6 * 24 * 3600 * 1000);
  });
});

describe("restore as seq N", () => {
  it("creates a new head equal to the old snapshot, keeping anchors on untouched text", async () => {
    const { owner, ws, artifact, patch } = await setup();
    const { thread } = await json<{ thread: { id: string } }>(
      await comment(owner.cookie, ws.slug, artifact.id, { quoteExact: "Images live", bodyMarkdown: "?" }),
    );
    await patch(1, "Fast reads.", "Slow reads.\nMore text.");
    const res = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions/1/restore`, {
      method: "POST",
      auth: owner.cookie,
    });
    expect(await json(res)).toMatchObject({ success: true, headSeq: 3 });
    const after = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(after.contentMarkdown).toBe(DOC);
    const anchor = after.comments.find((c) => c.id === thread.id);
    expect(anchor).toMatchObject({ status: "open", anchorSeq: 3 });
    expect(after.contentMarkdown.slice(anchor?.startOffsetUtf16 ?? -1, anchor?.endOffsetUtf16 ?? -1)).toBe(
      "Images live",
    );
    const revisions = await json<{ revisions: { seq: number; label: string }[] }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions`, { auth: owner.cookie }),
    );
    expect(revisions.revisions[0]).toMatchObject({ seq: 3, label: "Restored seq 1" });

    const bad = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions/9/restore`, {
      method: "POST",
      auth: owner.cookie,
    });
    expect(bad.status).toBe(404);
  });
});

describe("member removal", () => {
  it("removes members but never the last owner", async () => {
    const owner = await signup("Hoang");
    const linh = await signup("Linh");
    const ws = await createWorkspace(owner);
    const me = await json<{ user: { email: string } }>(await call("/v1/me", { auth: linh.cookie }));
    await call(`/v1/workspaces/${ws.slug}/members`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ email: me.user.email, role: "commenter" }),
    });
    expect((await call(`/v1/workspaces/${ws.slug}`, { auth: linh.cookie })).status).toBe(200);

    expect(
      (await call(`/v1/workspaces/${ws.slug}/members/${linh.userId}`, { method: "DELETE", auth: linh.cookie })).status,
    ).toBe(403);
    expect(
      (await call(`/v1/workspaces/${ws.slug}/members/${linh.userId}`, { method: "DELETE", auth: owner.cookie })).status,
    ).toBe(200);
    expect((await call(`/v1/workspaces/${ws.slug}`, { auth: linh.cookie })).status).toBe(404);

    const last = await call(`/v1/workspaces/${ws.slug}/members/${owner.userId}`, {
      method: "DELETE",
      auth: owner.cookie,
    });
    expect(last.status).toBe(409);
    expect(await json(last)).toMatchObject({ error: "last_owner" });
  });
});

describe("same-origin deploy (web + API on one host)", () => {
  it("uses SameSite=Lax only when the API is the sole allowed origin", () => {
    expect(sessionSameSite("https://app.example.com/v1/auth/login", ["https://app.example.com"])).toBe("Lax");
    expect(sessionSameSite("https://api.example.com/v1/auth/login", ["https://app.example.com"])).toBe("None");
    expect(sessionSameSite("http://localhost:8787/v1/auth/login", ["http://localhost:5173"])).toBe("Lax");
  });

  it("accepts cookie mutations and WebSocket upgrades from the API's own origin", async () => {
    const owner = await signup("Hoang");
    const ws = await createWorkspace(owner);
    const { secret } = await createToken(owner, ws.slug);
    const artifact = await createArtifact(secret, ws.slug, "Spec", DOC);
    const sameOrigin = new URL(BASE).origin;
    const res = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/comments`, {
      method: "POST",
      auth: owner.cookie,
      headers: { origin: sameOrigin },
      body: JSON.stringify({ quoteExact: "Fast reads.", bodyMarkdown: "same-origin" }),
    });
    expect(res.status).toBe(201);
    const upgrade = await exports.default.fetch(`${BASE}/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`, {
      headers: { Upgrade: "websocket", cookie: owner.cookie, origin: sameOrigin },
    });
    expect(upgrade.status).toBe(101);
    upgrade.webSocket?.accept();
    upgrade.webSocket?.close();
  });
});
