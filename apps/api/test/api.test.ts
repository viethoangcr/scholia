import { describe, expect, it } from "vitest";
import {
  type ArtifactBody,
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

## 1. Summary
95% of traffic is served by the stateless Worker.

## 3. Data
All uploaded images are stored in object storage.
`;

async function setup() {
  const owner = await signup("Hoang");
  const ws = await createWorkspace(owner);
  const { secret } = await createToken(owner, ws.slug);
  const artifact = await createArtifact(secret, ws.slug, "Agent-Native Architecture", SPEC);
  return { owner, ws, agent: secret, artifact };
}

describe("auth", () => {
  it("signs up, logs in and returns the session user with workspaces", async () => {
    const owner = await signup("Linh");
    const ws = await createWorkspace(owner);
    const me = await json<{ user: { id: string }; workspaces: { slug: string; role: string }[] }>(
      await call("/v1/me", { auth: owner.cookie }),
    );
    expect(me.user.id).toBe(owner.userId);
    expect(me.workspaces).toContainEqual(expect.objectContaining({ slug: ws.slug, role: "owner" }));
    expect((await call("/v1/me")).status).toBe(401);
  });

  it("rejects bad passwords, unknown tokens, revoked tokens and cross-origin cookie mutations", async () => {
    const owner = await signup("Mai");
    const ws = await createWorkspace(owner);
    const bad = await call("/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "nobody@example.com", password: "x" }),
    });
    expect(bad.status).toBe(401);
    expect((await call(`/v1/workspaces/${ws.slug}/artifacts`, { auth: "agt_live_bogus" })).status).toBe(401);

    const { token, secret } = await createToken(owner, ws.slug);
    expect((await call(`/v1/workspaces/${ws.slug}/artifacts`, { auth: secret })).status).toBe(200);
    await call(`/v1/workspaces/${ws.slug}/tokens/${token.id}`, { method: "DELETE", auth: owner.cookie });
    expect((await call(`/v1/workspaces/${ws.slug}/artifacts`, { auth: secret })).status).toBe(401);

    const csrf = await call(`/v1/workspaces/${ws.slug}/artifacts`, {
      method: "POST",
      auth: owner.cookie,
      headers: { origin: "https://evil.example" },
      body: JSON.stringify({ title: "x" }),
    });
    expect(csrf.status).toBe(403);
  });

  it("enforces workspace roles and hides other workspaces", async () => {
    const { ws, artifact } = await setup();
    const stranger = await signup("Stranger");
    expect((await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, { auth: stranger.cookie })).status).toBe(
      404,
    );
  });
});

describe("stateless artifacts & comments", () => {
  it("creates at seq 1 and reads by id or slug in one batch", async () => {
    const { ws, agent, artifact } = await setup();
    expect(artifact.headSeq).toBe(1);
    const bySlug = await readArtifact(agent, ws.slug, artifact.slug);
    expect(bySlug.artifact.id).toBe(artifact.id);
    expect(bySlug.contentMarkdown).toBe(SPEC);
    const list = await json<{ artifacts: { id: string; updatedByType: string }[] }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts`, { auth: agent }),
    );
    expect(list.artifacts[0]).toMatchObject({ id: artifact.id, updatedByType: "agent" });
  });

  it("dedupes long slugs", async () => {
    const { ws, agent } = await setup();
    const title = "Artifact Service on Cloudflare — Agent-Native Architecture, the long edition";
    const a = await createArtifact(agent, ws.slug, title, "x");
    const b = await createArtifact(agent, ws.slug, title, "y");
    expect(b.slug).toBe(`${a.slug}-2`);
  });

  it("creates comments by exact UTF-16 offsets, rejects stale or mismatched anchors", async () => {
    const { owner, ws, artifact } = await setup();
    const quote = "stored in object storage";
    const start = SPEC.indexOf(quote);
    const ok = await comment(owner.cookie, ws.slug, artifact.id, {
      anchorSeq: 1,
      startOffsetUtf16: start,
      endOffsetUtf16: start + quote.length,
      quoteExact: quote,
      bodyMarkdown: "Can we make sure all images are stored in R2?",
    });
    expect(ok.status).toBe(201);
    const { thread } = await json<{ thread: ArtifactBody["comments"][number] }>(ok);
    expect(thread).toMatchObject({ status: "open", sectionHeading: "## 3. Data", startOffsetUtf16: start });

    const stale = await comment(owner.cookie, ws.slug, artifact.id, {
      anchorSeq: 7,
      startOffsetUtf16: start,
      endOffsetUtf16: start + 3,
      quoteExact: "sto",
      bodyMarkdown: "x",
    });
    expect(stale.status).toBe(409);
    const mismatch = await comment(owner.cookie, ws.slug, artifact.id, {
      anchorSeq: 1,
      startOffsetUtf16: 0,
      endOffsetUtf16: 3,
      quoteExact: "nope",
      bodyMarkdown: "x",
    });
    expect(mismatch.status).toBe(422);
    expect((await readArtifact(owner.cookie, ws.slug, artifact.id)).artifact.openCommentCount).toBe(1);
  });

  it("lets agents anchor by quote and returns inline @comment markers", async () => {
    const { owner, ws, agent, artifact } = await setup();
    const res = await comment(owner.cookie, ws.slug, artifact.id, {
      quoteExact: "95% of traffic",
      bodyMarkdown: 'Is 95% "measured"?',
    });
    expect(res.status).toBe(201);
    const read = await readArtifact(agent, ws.slug, artifact.id, "?include_inline_comments=true");
    expect(read.annotatedMarkdown).toMatch(
      /<!-- @comment_start\[id="thr_[0-9a-f]+" author="Hoang" created="[^"]+"\]\n {2}Hoang: "Is 95% "measured"\?"\n-->95% of traffic<!-- @comment_end\[id="thr_[0-9a-f]+"\] -->/,
    );
    expect(read.contentMarkdown).toBe(SPEC);

    expect((await comment(agent, ws.slug, artifact.id, { quoteExact: "missing text", bodyMarkdown: "?" })).status).toBe(
      422,
    );
  });

  it("replies, resolves and reopens threads, keeping open_comment_count in sync", async () => {
    const { owner, ws, agent, artifact } = await setup();
    const { thread } = await json<{ thread: { id: string } }>(
      await comment(owner.cookie, ws.slug, artifact.id, { quoteExact: "stateless Worker", bodyMarkdown: "Source?" }),
    );
    const path = `/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/comments/${thread.id}`;
    const reply = await call(path, {
      method: "PATCH",
      auth: agent,
      body: JSON.stringify({ action: "reply", bodyMarkdown: "Estimated from the v1.2 workload." }),
    });
    expect(reply.status).toBe(200);
    const resolved = await call(path, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ action: "resolve" }),
    });
    expect((await json<{ thread: { status: string; messages: unknown[] } }>(resolved)).thread).toMatchObject({
      status: "resolved",
    });
    expect((await readArtifact(owner.cookie, ws.slug, artifact.id)).artifact.openCommentCount).toBe(0);
    const reopened = await call(path, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ action: "reopen" }),
    });
    const body = await json<{ thread: { status: string; messages: unknown[] } }>(reopened);
    expect(body.thread.status).toBe("open");
    expect(body.thread.messages).toHaveLength(2);
    expect((await readArtifact(owner.cookie, ws.slug, artifact.id)).artifact.openCommentCount).toBe(1);
  });

  it("blocks viewers from commenting", async () => {
    const { owner, ws, artifact } = await setup();
    const { secret } = await createToken(owner, ws.slug, "viewer", "Read-only bot");
    expect((await comment(secret, ws.slug, artifact.id, { quoteExact: "Spec", bodyMarkdown: "x" })).status).toBe(403);
  });
});

describe("public sharing", () => {
  it("serves public artifacts from edge cache with an immutable seq ETag and no comments", async () => {
    const { owner, ws, artifact } = await setup();
    expect((await call(`/v1/public/artifacts/${artifact.id}`)).status).toBe(404);
    const shared = await json<{ artifact: { publicSlug: string } }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/share`, {
        method: "POST",
        auth: owner.cookie,
        body: JSON.stringify({ isPublic: true }),
      }),
    );
    const slug = shared.artifact.publicSlug;
    const first = await call(`/v1/public/artifacts/${slug}`);
    expect(first.status).toBe(200);
    expect(first.headers.get("etag")).toBe(`"art-${artifact.id}-seq-1"`);
    expect(first.headers.get("x-scholia-cache")).toBe("MISS");
    const body = await json<{ contentMarkdown: string; comments?: unknown }>(first);
    expect(body.contentMarkdown).toBe(SPEC);
    expect(body.comments).toBeUndefined();

    const notModified = await call(`/v1/public/artifacts/${slug}`, {
      headers: { "if-none-match": `"art-${artifact.id}-seq-1"` },
    });
    expect(notModified.status).toBe(304);

    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/share`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ isPublic: false }),
    });
    expect((await call(`/v1/public/artifacts/${slug}`)).status).toBe(404);
  });
});
