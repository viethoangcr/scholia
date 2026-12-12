import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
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

const DOC = `# Spec

## 1. Summary
A stateless worker serves most reads.

## 3. Data
Images live in object storage.
`;

async function setup() {
  const owner = await signup("Hoang");
  const reviewer = await signup("Linh");
  const ws = await createWorkspace(owner);
  const { secret } = await createToken(owner, ws.slug);
  const artifact = await createArtifact(secret, ws.slug, "Agent-Native Architecture", DOC);
  const reviewerEmail = (await json<{ user: { email: string } }>(await call("/v1/me", { auth: reviewer.cookie }))).user
    .email;
  await call(`/v1/workspaces/${ws.slug}/members`, {
    method: "POST",
    auth: owner.cookie,
    body: JSON.stringify({ email: reviewerEmail, role: "commenter" }),
  });
  return { owner, reviewer, reviewerEmail, ws, agent: secret, artifact };
}

async function eventKinds(artifactId: string): Promise<string[]> {
  const { results } = await (env as unknown as Env).DB.prepare(
    "SELECT kind FROM activity_events WHERE artifact_id = ? ORDER BY created_at ASC, id ASC",
  )
    .bind(artifactId)
    .all<{ kind: string }>();
  return results.map((row) => row.kind);
}

describe("folders", () => {
  it("creates, lists, edits and deletes folders without deleting documents", async () => {
    const { owner, ws, artifact } = await setup();
    const created = await call(`/v1/workspaces/${ws.slug}/folders`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ name: "Specs", color: "#4954D8", position: 1 }),
    });
    expect(created.status).toBe(201);
    const folder = (await json<{ folder: { id: string; color: string } }>(created)).folder;
    expect(folder.color).toBe("#4954D8");

    const duplicate = await call(`/v1/workspaces/${ws.slug}/folders`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ name: "Specs" }),
    });
    expect(duplicate.status).toBe(409);

    // Metadata patch: folderId only, so head_seq must not move and the agent patch path stays untouched.
    const moved = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ folderId: folder.id }),
    });
    expect(moved.status).toBe(200);
    const movedBody = await json<{ artifact: { folderId: string; folder: { name: string }; headSeq: number } }>(moved);
    expect(movedBody.artifact).toMatchObject({ folderId: folder.id, folder: { name: "Specs" }, headSeq: 1 });

    // A title-only patch keeps the document where it is.
    const retitled = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ title: "Renamed while filed" }),
    });
    expect(retitled.status).toBe(200);
    const retitledBody = await json<{ artifact: { title: string; folderId: string; folder: { name: string } } }>(
      retitled,
    );
    expect(retitledBody.artifact).toMatchObject({
      title: "Renamed while filed",
      folderId: folder.id,
      folder: { name: "Specs" },
    });

    const list = await json<{ folders: { id: string; artifactCount: number }[] }>(
      await call(`/v1/workspaces/${ws.slug}/folders`, { auth: owner.cookie }),
    );
    expect(list.folders[0]).toMatchObject({ id: folder.id, artifactCount: 1 });

    const byFolder = await json<{ artifacts: { id: string }[] }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts?folder=${folder.id}`, { auth: owner.cookie }),
    );
    expect(byFolder.artifacts.map((a) => a.id)).toEqual([artifact.id]);
    const byFolderName = await json<{ artifacts: { id: string }[] }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts?folder=Specs`, { auth: owner.cookie }),
    );
    expect(byFolderName.artifacts.map((a) => a.id)).toEqual([artifact.id]);

    const renamed = await call(`/v1/workspaces/${ws.slug}/folders/${folder.id}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ name: "Runbooks" }),
    });
    expect(await json(renamed)).toMatchObject({ folder: { name: "Runbooks" } });

    expect(
      (await call(`/v1/workspaces/${ws.slug}/folders/${folder.id}`, { method: "DELETE", auth: owner.cookie })).status,
    ).toBe(200);
    const after = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(after.artifact).toMatchObject({ folderId: null, folder: null, headSeq: 1 });
  });
});

describe("favourites, read cursors and updates", () => {
  it("tracks favourites and unread state, and filters the updates feed", async () => {
    const { owner, ws, artifact } = await setup();
    const updates = async (query = "") =>
      json<{ artifacts: { id: string; unread: boolean; isFavorite: boolean; lastActivity: { kind: string } }[] }>(
        await call(`/v1/workspaces/${ws.slug}/updates${query}`, { auth: owner.cookie }),
      );

    const initial = await updates();
    expect(initial.artifacts[0]).toMatchObject({ id: artifact.id, unread: true, isFavorite: false });
    expect(initial.artifacts[0]?.lastActivity.kind).toBe("artifact_created");

    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/seen`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ seq: 1 }),
    });
    expect((await updates()).artifacts[0]).toMatchObject({ unread: false });
    expect((await updates("?filter=unread")).artifacts).toHaveLength(0);

    // A new head makes it unread again, and a read cursor never moves backwards.
    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ baseSeq: 1, operations: [{ op: "append", content: "## 4. Loop" }] }),
    });
    expect((await updates("?filter=unread")).artifacts).toHaveLength(1);
    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/seen`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ seq: 1 }),
    });
    expect((await updates()).artifacts[0]).toMatchObject({ lastSeenSeq: 1, unread: true });

    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/favorite`, {
      method: "PUT",
      auth: owner.cookie,
    });
    expect((await updates("?view=favorites")).artifacts.map((a) => a.id)).toEqual([artifact.id]);
    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/favorite`, {
      method: "DELETE",
      auth: owner.cookie,
    });
    expect((await updates("?view=favorites")).artifacts).toHaveLength(0);
  });
});

describe("needs you", () => {
  it("collects agent questions, review requests and orphaned comments", async () => {
    const { owner, reviewerEmail, ws, agent, artifact } = await setup();
    const asked = await comment(agent, ws.slug, artifact.id, {
      quoteExact: "A stateless worker",
      bodyMarkdown: "Should this cite the workload model?",
      choices: ["Add a footnote", "Wait for measured numbers"],
    });
    expect(asked.status).toBe(201);

    const review = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/review-requests`, {
      method: "POST",
      auth: owner.cookie,
      body: JSON.stringify({ requestedOf: reviewerEmail }),
    });
    expect(review.status).toBe(201);
    const reviewId = (await json<{ reviewRequest: { id: string } }>(review)).reviewRequest.id;

    const orphanRes = await comment(owner.cookie, ws.slug, artifact.id, {
      quoteExact: "Images live",
      bodyMarkdown: "Which bucket?",
    });
    expect(orphanRes.status).toBe(201);
    // Remove the quoted text without resolving the thread.
    const removed = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({
        baseSeq: 1,
        operations: [{ op: "replace_text", search: "Images live in object storage.", content: "" }],
      }),
    });
    expect(removed.status).toBe(200);

    const needs = await json<{
      items: { kind: string; threadId?: string; reviewRequestId?: string; choices?: string[] }[];
      counts: { agentQuestions: number; reviewRequests: number; orphanedComments: number };
    }>(await call(`/v1/workspaces/${ws.slug}/needs-you`, { auth: owner.cookie }));
    expect(needs.counts).toEqual({ agentQuestions: 1, reviewRequests: 1, orphanedComments: 1 });
    expect(needs.items.find((i) => i.kind === "agent_question")?.choices).toEqual([
      "Add a footnote",
      "Wait for measured numbers",
    ]);
    expect(needs.items.find((i) => i.kind === "review_request")?.reviewRequestId).toBe(reviewId);
    expect(needs.items.find((i) => i.kind === "orphaned_comment")).toBeTruthy();

    const resolved = await call(`/v1/workspaces/${ws.slug}/review-requests/${reviewId}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(await json(resolved)).toMatchObject({ reviewRequest: { status: "resolved" } });
    const afterReview = await json<{ counts: { reviewRequests: number } }>(
      await call(`/v1/workspaces/${ws.slug}/needs-you`, { auth: owner.cookie }),
    );
    expect(afterReview.counts.reviewRequests).toBe(0);
  });
});

describe("search", () => {
  it("finds documents with FTS5, comments and agents", async () => {
    const { owner, ws, artifact } = await setup();
    await comment(owner.cookie, ws.slug, artifact.id, {
      quoteExact: "A stateless worker",
      bodyMarkdown: "Measure the throughput budget before shipping",
    });

    const docs = await json<{ documents: { id: string; snippet: string }[] }>(
      await call(`/v1/workspaces/${ws.slug}/search?q=stateless`, { auth: owner.cookie }),
    );
    expect(docs.documents.map((d) => d.id)).toContain(artifact.id);
    expect(docs.documents[0]?.snippet).toContain("stateless");

    const comments = await json<{ comments: { artifact_id: string; body_markdown: string }[]; agents: unknown[] }>(
      await call(`/v1/workspaces/${ws.slug}/search?q=throughput`, { auth: owner.cookie }),
    );
    expect(comments.comments[0]).toMatchObject({ artifact_id: artifact.id });

    const agents = await json<{ agents: { kind: string; name: string }[] }>(
      await call(`/v1/workspaces/${ws.slug}/search?q=Claude`, { auth: owner.cookie }),
    );
    expect(agents.agents).toContainEqual(expect.objectContaining({ kind: "agent", name: "Claude Architect Agent" }));

    const none = await json<{ documents: unknown[] }>(
      await call(`/v1/workspaces/${ws.slug}/search?q=x`, { auth: owner.cookie }),
    );
    expect(none.documents).toHaveLength(0);
  });
});

describe("whole-document comments and answer choices", () => {
  it("creates a document thread with mentions and renders it in the annotation header", async () => {
    const { owner, ws, artifact } = await setup();
    const res = await comment(owner.cookie, ws.slug, artifact.id, {
      anchorKind: "document",
      bodyMarkdown: "Message everyone: freeze edits before the demo.",
      mentions: ["Claude Architect Agent"],
    });
    expect(res.status).toBe(201);
    const thread = (await json<{ thread: ArtifactBody["comments"][number] }>(res)).thread;
    expect(thread).toMatchObject({
      anchorKind: "document",
      startOffsetUtf16: null,
      endOffsetUtf16: null,
      quoteExact: null,
      mentions: ["Claude Architect Agent"],
    });

    const read = await readArtifact(owner.cookie, ws.slug, artifact.id, "?include_inline_comments=true");
    expect(read.annotatedMarkdown).toContain("<!-- @document_comments");
    expect(read.annotatedMarkdown).toContain("Message everyone: freeze edits before the demo.");
    expect(read.contentMarkdown).toBe(DOC);
  });

  it("lets an agent ask with choices and records the human's answer on the message", async () => {
    const { owner, ws, agent, artifact } = await setup();
    const question = await comment(agent, ws.slug, artifact.id, {
      quoteExact: "A stateless worker",
      bodyMarkdown: "Which citation style do you want?",
      choices: ["Footnote", "Inline source"],
    });
    expect(question.status).toBe(201);
    const threadId = (await json<{ thread: { id: string } }>(question)).thread.id;

    const annotated = await readArtifact(owner.cookie, ws.slug, artifact.id, "?include_inline_comments=true");
    expect(annotated.annotatedMarkdown).toContain("choices: Footnote | Inline source");

    const answered = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/comments/${threadId}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ answerChoice: "Footnote" }),
    });
    expect(answered.status).toBe(200);
    const thread = (
      await json<{
        thread: { messages: { bodyMarkdown: string; choices: string[]; answeredChoice: string | null }[] };
      }>(answered)
    ).thread;
    expect(thread.messages[0]).toMatchObject({ choices: ["Footnote", "Inline source"], answeredChoice: "Footnote" });
    expect(thread.messages[1]?.bodyMarkdown).toBe("Answer: Footnote");
    expect(await eventKinds(artifact.id)).toContain("comment_answered");

    const annotatedAfter = await readArtifact(owner.cookie, ws.slug, artifact.id, "?include_inline_comments=true");
    expect(annotatedAfter.annotatedMarkdown).toContain("answered: Footnote");

    const unknown = await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/comments/${threadId}`, {
      method: "PATCH",
      auth: owner.cookie,
      body: JSON.stringify({ answerChoice: "Nope" }),
    });
    expect(unknown.status).toBe(422);

    const humanChoices = await comment(owner.cookie, ws.slug, artifact.id, {
      quoteExact: "A stateless worker",
      bodyMarkdown: "Am I allowed?",
      choices: ["Yes", "No"],
    });
    expect(humanChoices.status).toBe(422);
  });
});

describe("detail enrichment and revision diffstats", () => {
  it("returns folder, favourite, unread, activity and line diffstats", async () => {
    const { owner, ws, agent, artifact } = await setup();
    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/favorite`, {
      method: "PUT",
      auth: owner.cookie,
    });
    await comment(owner.cookie, ws.slug, artifact.id, {
      quoteExact: "A stateless worker",
      bodyMarkdown: "Add evidence.",
    });
    await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}`, {
      method: "PATCH",
      auth: agent,
      body: JSON.stringify({
        baseSeq: 1,
        summaryLabel: "Add evidence",
        operations: [{ op: "append", content: "## 9. Evidence\nMeasured." }],
        commentActions: [
          { threadId: await lastThreadId(owner.cookie, ws.slug, artifact.id), replyMarkdown: "Added.", resolve: true },
        ],
      }),
    });

    const detail = await readArtifact(owner.cookie, ws.slug, artifact.id);
    expect(detail.artifact).toMatchObject({
      isFavorite: true,
      unread: true,
      lastSeenSeq: 0,
      resolvedCommentCount: 1,
      createdByType: "agent",
      createdByName: "Claude Architect Agent",
    });
    expect(detail.artifact.lastActivity?.kind).toBe("artifact_patched");
    expect(detail.artifact.revisions.linesAdded).toBeGreaterThan(0);

    const revisions = await json<{ revisions: { seq: number; linesAdded: number; linesDeleted: number }[] }>(
      await call(`/v1/workspaces/${ws.slug}/artifacts/${artifact.id}/revisions`, { auth: owner.cookie }),
    );
    expect(revisions.revisions[0]).toMatchObject({ seq: 2 });
    expect(revisions.revisions[0]?.linesAdded).toBeGreaterThan(0);

    const kinds = await eventKinds(artifact.id);
    expect(kinds).toEqual(expect.arrayContaining(["artifact_created", "comment_created", "artifact_patched"]));
    const patched = await (env as unknown as Env).DB.prepare(
      "SELECT payload_json FROM activity_events WHERE artifact_id = ? AND kind = 'artifact_patched' ORDER BY created_at DESC LIMIT 1",
    )
      .bind(artifact.id)
      .first<{ payload_json: string }>();
    expect(JSON.parse(patched?.payload_json ?? "{}")).toMatchObject({ fromSeq: 1, toSeq: 2 });
  });
});

async function lastThreadId(auth: string, ws: string, artifactId: string): Promise<string> {
  const res = await json<{ comments: { id: string }[] }>(
    await call(`/v1/workspaces/${ws}/artifacts/${artifactId}/comments`, { auth }),
  );
  return res.comments[0]?.id ?? "";
}
