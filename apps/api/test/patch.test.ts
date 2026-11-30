import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  type ArtifactBody,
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

const SPEC = `# Spec

## 2. Routing
Edge cache / D1 serves reads.

## 3. Data
All uploaded images are stored in object storage, while revision snapshots are kept in local SQLite.

## 5. Client
Comment anchors are stored as UTF-16 offsets.
`;

async function setup() {
  const owner = await signup("Hoang");
  const ws = await createWorkspace(owner);
  const { secret } = await createToken(owner, ws.slug);
  const artifact = await createArtifact(secret, ws.slug, "Spec", SPEC);
  const thread = async (quoteExact: string, bodyMarkdown = "?") =>
    (
      await json<{ thread: { id: string } }>(
        await comment(owner.cookie, ws.slug, artifact.id, { quoteExact, bodyMarkdown }),
      )
    ).thread.id;
  const patch = (body: Record<string, unknown>) =>
    call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: secret,
      body: JSON.stringify(body),
    });
  return { owner, ws, agent: secret, artifact, thread, patch };
}

describe("agent PATCH via ArtifactCoordinator", () => {
  it("applies text + comment actions atomically, bumps head_seq once and shifts remaining anchors", async () => {
    const { owner, ws, artifact, thread, patch } = await setup();
    const r2Thread = await thread("stored in object storage", "Store images in R2?");
    const laterThread = await thread("UTF-16 offsets", "Explain");
    const before = await readArtifact(owner.cookie, ws.slug, artifact.id);
    const laterBefore = before.comments.find((c) => c.id === laterThread);

    const res = await patch({
      baseSeq: 1,
      summaryLabel: "Address Hoang's review comments on R2 storage",
      operations: [
        { op: "replace_text", targetCommentId: r2Thread, content: "stored in R2 (blobs/{ws}/{artifact}/…)" },
      ],
      commentActions: [{ threadId: r2Thread, replyMarkdown: "Updated § 3 to store images in R2.", resolve: true }],
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ success: true, headSeq: 2, appliedOps: 1, resolvedThreadIds: [r2Thread] });

    const after = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(after.artifact).toMatchObject({ headSeq: 2, openCommentCount: 1 });
    expect(after.contentMarkdown).toContain("are stored in R2 (blobs/{ws}/{artifact}/…), while");
    const resolved = after.comments.find((c) => c.id === r2Thread);
    expect(resolved).toMatchObject({ status: "resolved", resolvedInSeq: 2 });
    expect(resolved?.messages.at(-1)).toMatchObject({
      authorType: "agent",
      bodyMarkdown: "Updated § 3 to store images in R2.",
    });
    const later = after.comments.find((c) => c.id === laterThread);
    const delta = "stored in R2 (blobs/{ws}/{artifact}/…)".length - "stored in object storage".length;
    expect(later).toMatchObject({ anchorSeq: 2, startOffsetUtf16: (laterBefore?.startOffsetUtf16 ?? 0) + delta });
    expect(after.contentMarkdown.slice(later?.startOffsetUtf16, later?.endOffsetUtf16)).toBe("UTF-16 offsets");

    const revisions = await json<{ revisions: { seq: number; authorType: string; resolvedThreadIds: string[] }[] }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions`, { auth: owner.cookie }),
    );
    expect(revisions.revisions.map((r) => r.seq)).toEqual([2, 1]);
    expect(revisions.revisions[0]).toMatchObject({ authorType: "agent", resolvedThreadIds: [r2Thread] });
    const rev = await json<{ revision: { markdownSnapshot: string; unifiedDiff: string } }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions?seq=2`, { auth: owner.cookie }),
    );
    expect(rev.revision.markdownSnapshot).toBe(after.contentMarkdown);
    expect(rev.revision.unifiedDiff).toContain("+All uploaded images are stored in R2");
  });

  it("orphans threads whose quote is removed without resolution", async () => {
    const { owner, ws, artifact, thread, patch } = await setup();
    const doomed = await thread("serves reads");
    const res = await patch({
      baseSeq: 1,
      operations: [{ op: "replace_section", headingPath: ["## 2. Routing"], content: "Everything is cached." }],
    });
    expect(await json(res)).toMatchObject({ success: true, orphanedThreadIds: [doomed] });
    const after = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(after.comments.find((c) => c.id === doomed)?.status).toBe("orphaned");
    expect(after.artifact.openCommentCount).toBe(0);
  });

  it("fast-forwards stale but non-overlapping patches and rejects overlapping ones with 409", async () => {
    const { owner, ws, artifact, patch } = await setup();
    const [a, b] = await Promise.all([
      patch({ baseSeq: 1, operations: [{ op: "replace_text", search: "Edge cache / D1", content: "Edge Cache" }] }),
      patch({
        baseSeq: 1,
        operations: [{ op: "replace_text", search: "UTF-16 offsets", content: "UTF-16 code units" }],
      }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const after = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(after.artifact.headSeq).toBe(3);
    expect(after.contentMarkdown).toContain("Edge Cache serves reads");
    expect(after.contentMarkdown).toContain("UTF-16 code units");

    const conflict = await patch({
      baseSeq: 1,
      operations: [{ op: "replace_text", search: "Edge Cache", content: "x" }],
    });
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toMatchObject({
      error: "conflict",
      conflict: { expectedBaseSeq: 1, actualHeadSeq: 3, currentMarkdown: after.contentMarkdown },
    });
  });

  it("rejects invalid operations without bumping head_seq", async () => {
    const { owner, ws, artifact, patch } = await setup();
    const bad = await patch({ baseSeq: 1, operations: [{ op: "replace_text", search: "missing", content: "x" }] });
    expect(bad.status).toBe(422);
    expect((await readArtifact(owner.cookie, ws.slug, artifact.id)).artifact.headSeq).toBe(1);
  });

  it("overflows bodies above 1 MB to R2 and still reads them", async () => {
    const { owner, ws, artifact, patch } = await setup();
    const big = "x".repeat(1_100_000);
    const res = await patch({ baseSeq: 1, operations: [{ op: "append", content: big }] });
    expect(res.status).toBe(200);
    const after = await json<ArtifactBody & { artifact: { contentStorage: string } }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, { auth: owner.cookie }),
    );
    expect(after.artifact.contentStorage).toBe("r2_overflow");
    expect(after.contentMarkdown.endsWith(`${big}\n`)).toBe(true);
  });
});

describe("hibernatable live push", () => {
  it("pushes presence, comment_created and artifact_patched to connected viewers", async () => {
    const { owner, ws, artifact, thread, patch } = await setup();
    const res = await exports.default.fetch(`${BASE}/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`, {
      headers: { Upgrade: "websocket", cookie: owner.cookie },
    });
    expect(res.status).toBe(101);
    const socket = res.webSocket;
    if (!socket) throw new Error("no websocket");
    const events: { type: string; payload: Record<string, unknown> }[] = [];
    const waitFor = (type: string) =>
      new Promise<void>((resolve) => {
        const check = () => (events.some((e) => e.type === type) ? resolve() : setTimeout(check, 10));
        check();
      });
    socket.accept();
    socket.addEventListener("message", (event) => {
      events.push(JSON.parse(String(event.data)));
    });

    const threadId = await thread("serves reads", "Why?");
    await waitFor("comment_created");
    await patch({
      baseSeq: 1,
      summaryLabel: "Tighten routing",
      operations: [{ op: "append", content: "## 9. Roadmap" }],
    });
    await waitFor("artifact_patched");
    expect(events.find((e) => e.type === "comment_created")?.payload).toMatchObject({ id: threadId });
    expect(events.find((e) => e.type === "agent_status")?.payload).toMatchObject({ state: "patching" });
    expect(events.find((e) => e.type === "artifact_patched")?.payload).toMatchObject({
      headSeq: 2,
      summaryLabel: "Tighten routing",
      actorName: "Claude Architect Agent",
    });
    socket.close();
  });

  it("keeps comments away from anonymous public sockets and rejects foreign WebSocket origins", async () => {
    const { owner, ws, artifact, thread } = await setup();
    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/share`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ isPublic: true }),
    });
    const url = `${BASE}/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/ws`;
    const evil = await exports.default.fetch(url, {
      headers: { Upgrade: "websocket", cookie: owner.cookie, origin: "https://evil.example" },
    });
    expect(evil.status).toBe(403);

    const res = await exports.default.fetch(url, { headers: { Upgrade: "websocket" } });
    const socket = res.webSocket;
    if (!socket) throw new Error("no websocket");
    const events: { type: string; payload: Record<string, unknown> }[] = [];
    socket.accept();
    socket.addEventListener("message", (event) => {
      events.push(JSON.parse(String(event.data)));
    });
    await thread("serves reads", "Private reviewer note");
    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: (await createToken(owner, ws.slug)).secret,
      body: JSON.stringify({ baseSeq: 1, operations: [{ op: "append", content: "x" }] }),
    });
    for (let i = 0; i < 100 && !events.some((e) => e.type === "artifact_patched"); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(events.some((e) => e.type === "artifact_patched")).toBe(true);
    expect(events.some((e) => e.type.startsWith("comment_"))).toBe(false);
    expect(events.find((e) => e.type === "presence")?.payload.people).toBeUndefined();
    socket.close();
  });
});
