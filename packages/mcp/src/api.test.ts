import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { type Fetch, loadConfig, ScholiaApiError, ScholiaClient, text } from "./api.js";
import { createScholiaServer } from "./server.js";

describe("mcp api helpers", () => {
  it("wraps strings and objects into MCP text content", () => {
    expect(text("ok")).toEqual({ content: [{ type: "text", text: "ok" }] });
    expect(text({ a: 1 }, true)).toEqual({ content: [{ type: "text", text: '{\n  "a": 1\n}' }], isError: true });
  });

  it("formats ScholiaApiError with status and body", () => {
    const err = new ScholiaApiError(404, "not_found");
    expect(err.name).toBe("ScholiaApiError");
    expect(err.message).toBe("Scholia API 404: not_found");
  });

  it("reads flags before env vars", () => {
    expect(loadConfig(["--workspace", "platform-eng", "--token=t1"], { SCHOLIA_API_URL: "http://api" })).toEqual({
      apiUrl: "http://api",
      token: "t1",
      workspace: "platform-eng",
    });
  });
});

async function connect(fetchImpl: Fetch) {
  const server = createScholiaServer(
    new ScholiaClient({ apiUrl: "http://api", token: "agt_live_x", workspace: "platform-eng" }, fetchImpl),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const [item] = result.content as { type: string; text: string }[];
  return item?.text ?? "";
}

describe("scholia MCP tools", () => {
  it("exposes the six spec tools", async () => {
    const client = await connect(async () => Response.json({}));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "artifact_comments",
      "artifact_create",
      "artifact_list",
      "artifact_patch",
      "artifact_read",
      "artifact_upload_image",
    ]);
  });

  it("artifact_read returns headSeq and inline-annotated markdown with bearer auth", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const client = await connect(async (input, init) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
      return Response.json({
        artifact: { id: "a1", title: "Spec", headSeq: 42, openCommentCount: 1, editMode: "readonly_comment" },
        urls: { workspace: "http://web/w/platform-eng/a/spec", public: null },
        contentMarkdown: "raw",
        annotatedMarkdown: '<!-- @comment_start[id="thr_1"] -->x<!-- @comment_end[id="thr_1"] -->',
        comments: [],
      });
    });
    const out = firstText(await client.callTool({ name: "artifact_read", arguments: { artifactId: "a1" } }));
    expect(calls[0]).toEqual({
      url: "http://api/v1/workspaces/platform-eng/artifacts/a1?include_inline_comments=true&comments=open",
      auth: "Bearer agt_live_x",
    });
    expect(out).toContain("headSeq: 42");
    expect(out).toContain('@comment_start[id="thr_1"]');
  });

  it("artifact_patch forwards operations + commentActions and surfaces API errors", async () => {
    let body: unknown;
    const client = await connect(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return new Response('{"error":"conflict"}', { status: 409 });
    });
    const result = await client.callTool({
      name: "artifact_patch",
      arguments: {
        artifactId: "a1",
        baseSeq: 41,
        summaryLabel: "Address comments",
        operations: [{ op: "replace_text", targetCommentId: "thr_1", content: "R2" }],
        commentActions: [{ threadId: "thr_1", replyMarkdown: "Done", resolve: true }],
      },
    });
    expect(body).toEqual({
      baseSeq: 41,
      summaryLabel: "Address comments",
      operations: [{ op: "replace_text", targetCommentId: "thr_1", content: "R2" }],
      commentActions: [{ threadId: "thr_1", replyMarkdown: "Done", resolve: true }],
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("409");
  });

  it("artifact_list forwards folder, unreadOnly and needsAgent filters", async () => {
    let url = "";
    const client = await connect(async (input) => {
      url = String(input);
      return Response.json({ artifacts: [{ id: "a1", title: "Spec", slug: "spec", headSeq: 3 }] });
    });
    const out = firstText(
      await client.callTool({
        name: "artifact_list",
        arguments: { folder: "Specs", unreadOnly: true, needsAgent: true },
      }),
    );
    expect(url).toBe("http://api/v1/workspaces/platform-eng/artifacts?folder=Specs&unreadOnly=true&needsAgent=true");
    expect(out).toContain('"slug": "spec"');
  });

  it("artifact_create posts the optional folder", async () => {
    let body: unknown;
    const client = await connect(async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ artifact: { id: "a2", headSeq: 1 }, urls: {} });
    });
    await client.callTool({
      name: "artifact_create",
      arguments: { title: "Spec", contentMarkdown: "# Spec", folder: "Specs" },
    });
    expect(body).toEqual({ title: "Spec", contentMarkdown: "# Spec", folder: "Specs" });
  });

  it("artifact_comments asks with choice chips on a document anchor", async () => {
    let body: unknown;
    let method = "";
    const client = await connect(async (_input, init) => {
      method = init?.method ?? "";
      body = init?.body ? JSON.parse(String(init.body)) : undefined;
      return Response.json({ thread: { id: "thr_1" } }, { status: 201 });
    });
    await client.callTool({
      name: "artifact_comments",
      arguments: {
        artifactId: "a1",
        action: "ask",
        bodyMarkdown: "Which citation style?",
        choices: ["Footnote", "Inline"],
      },
    });
    expect(method).toBe("POST");
    expect(body).toEqual({
      bodyMarkdown: "Which citation style?",
      anchorKind: "document",
      choices: ["Footnote", "Inline"],
    });
  });
});
