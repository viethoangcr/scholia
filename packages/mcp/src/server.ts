import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ScholiaApiError, type ScholiaClient, text } from "./api.js";

interface Thread {
  id: string;
  status: string;
  sectionHeading: string | null;
  quoteExact: string;
  messages: { authorType: string; authorName: string; bodyMarkdown: string }[];
}

interface ArtifactResponse {
  artifact: { id: string; title: string; headSeq: number; openCommentCount: number; editMode: string };
  urls: { workspace: string; public: string | null };
  contentMarkdown: string;
  annotatedMarkdown?: string;
  comments: Thread[];
}

const workspace = z.string().optional().describe("Workspace slug or id (defaults to the server's --workspace)");

const operationSchema = z.object({
  op: z.enum(["replace_section", "insert_after_heading", "replace_text", "append"]),
  headingPath: z
    .array(z.string())
    .optional()
    .describe('Nested heading lines, e.g. ["## 3. Data", "### 3.1 D1"]. replace_section replaces the body under it.'),
  targetCommentId: z
    .string()
    .optional()
    .describe("Replace exactly the text wrapped by this @comment thread (replace_text without search)"),
  search: z.string().optional().describe("Exact, unique substring within the scope to replace"),
  content: z.string().describe("Replacement Markdown"),
});

const commentActionSchema = z.object({
  threadId: z.string(),
  replyMarkdown: z.string().optional(),
  resolve: z.boolean().optional().describe("true resolves the thread in this patch; false reopens it"),
});

function describeError(err: unknown) {
  if (err instanceof ScholiaApiError) return text(`Scholia API ${err.status}: ${err.body}`, true);
  return text(err instanceof Error ? err.message : String(err), true);
}

/** Registers the six agent-loop tools from spec §7.2 against a Scholia API client. */
export function createScholiaServer(client: ScholiaClient): McpServer {
  const server = new McpServer({ name: "scholia", version: "0.2.0" });
  const safe =
    <A>(handler: (args: A) => Promise<ReturnType<typeof text>>) =>
    async (args: A) => {
      try {
        return await handler(args);
      } catch (err) {
        return describeError(err);
      }
    };
  const base = (ws: string | undefined, artifactId?: string) =>
    `/v1/workspaces/${client.workspace(ws)}/artifacts${artifactId ? `/${encodeURIComponent(artifactId)}` : ""}`;

  server.registerTool(
    "artifact_list",
    {
      title: "List artifacts",
      description: "Lists artifacts in a workspace. Set onlyWithOpenComments to find human comments awaiting action.",
      inputSchema: { workspace, onlyWithOpenComments: z.boolean().optional() },
    },
    safe(async ({ workspace: ws, onlyWithOpenComments }) => {
      const res = await client.request<{ artifacts: Record<string, unknown>[] }>(
        `${base(ws)}${onlyWithOpenComments ? "?onlyWithOpenComments=true" : ""}`,
      );
      return text(
        res.artifacts.map(({ id, title, slug, headSeq, openCommentCount, editMode, updatedByName }) => ({
          id,
          title,
          slug,
          headSeq,
          openCommentCount,
          editMode,
          updatedByName,
        })),
      );
    }),
  );

  server.registerTool(
    "artifact_read",
    {
      title: "Read artifact",
      description:
        "Reads artifact Markdown plus headSeq (use it as baseSeq for artifact_patch). By default every passage with an " +
        'open human comment is wrapped in <!-- @comment_start[id="thr_…"] --> … <!-- @comment_end[id="thr_…"] --> markers.',
      inputSchema: { workspace, artifactId: z.string(), includeOpenComments: z.boolean().optional().default(true) },
    },
    safe(async ({ workspace: ws, artifactId, includeOpenComments }) => {
      const res = await client.request<ArtifactResponse>(
        `${base(ws, artifactId)}${includeOpenComments ? "?include_inline_comments=true&comments=open" : ""}`,
      );
      const header = [
        `artifactId: ${res.artifact.id}`,
        `title: ${res.artifact.title}`,
        `headSeq: ${res.artifact.headSeq}`,
        `openComments: ${res.artifact.openCommentCount}`,
        `editMode: ${res.artifact.editMode}`,
        `url: ${res.urls.workspace}`,
      ].join("\n");
      return text(`${header}\n---\n${includeOpenComments ? (res.annotatedMarkdown ?? "") : res.contentMarkdown}`);
    }),
  );

  server.registerTool(
    "artifact_patch",
    {
      title: "Patch artifact",
      description:
        "Atomically applies text operations and comment actions (reply/resolve) in one revision: shifts remaining " +
        "comment anchors and bumps headSeq once. Prefer targetCommentId to rewrite commented text.",
      inputSchema: {
        workspace,
        artifactId: z.string(),
        baseSeq: z.number().int().positive(),
        summaryLabel: z.string(),
        operations: z.array(operationSchema),
        commentActions: z.array(commentActionSchema).optional(),
      },
    },
    safe(async ({ workspace: ws, artifactId, ...payload }) =>
      text(await client.request(base(ws, artifactId), { method: "PATCH", body: JSON.stringify(payload) })),
    ),
  );

  server.registerTool(
    "artifact_create",
    {
      title: "Create artifact",
      description: "Publishes a new Markdown artifact and returns its workspace and public URLs.",
      inputSchema: { workspace, title: z.string(), contentMarkdown: z.string(), isPublic: z.boolean().optional() },
    },
    safe(async ({ workspace: ws, ...payload }) => {
      const res = await client.request<{ artifact: { id: string; headSeq: number }; urls: unknown }>(base(ws), {
        method: "POST",
        body: JSON.stringify(payload),
      });
      return text({ artifactId: res.artifact.id, headSeq: res.artifact.headSeq, urls: res.urls });
    }),
  );

  server.registerTool(
    "artifact_comments",
    {
      title: "Manage comments",
      description:
        "Lists, creates (anchored by quoteExact), replies to, or resolves comment threads without editing the body — " +
        "e.g. to ask the human a clarifying question.",
      inputSchema: {
        workspace,
        artifactId: z.string(),
        action: z.enum(["list", "reply", "resolve", "create"]),
        threadId: z.string().optional(),
        bodyMarkdown: z.string().optional(),
        quoteExact: z.string().optional(),
      },
    },
    safe(async ({ workspace: ws, artifactId, action, threadId, bodyMarkdown, quoteExact }) => {
      const path = `${base(ws, artifactId)}/comments`;
      if (action === "list") {
        const res = await client.request<{ headSeq: number; comments: Thread[] }>(path);
        return text({
          headSeq: res.headSeq,
          threads: res.comments.map((t) => ({
            id: t.id,
            status: t.status,
            sectionHeading: t.sectionHeading,
            quoteExact: t.quoteExact,
            messages: t.messages.map((m) => `${m.authorName} (${m.authorType}): ${m.bodyMarkdown}`),
          })),
        });
      }
      if (action === "create") {
        if (!quoteExact || !bodyMarkdown) throw new Error("create needs quoteExact and bodyMarkdown");
        return text(await client.request(path, { method: "POST", body: JSON.stringify({ quoteExact, bodyMarkdown }) }));
      }
      if (!threadId) throw new Error(`${action} needs threadId`);
      return text(
        await client.request(`${path}/${encodeURIComponent(threadId)}`, {
          method: "PATCH",
          body: JSON.stringify({ action, bodyMarkdown }),
        }),
      );
    }),
  );

  server.registerTool(
    "artifact_upload_image",
    {
      title: "Upload image",
      description: "Uploads a local PNG/JPEG/GIF/WebP/AVIF to R2 and returns a Markdown image reference to paste.",
      inputSchema: { workspace, artifactId: z.string(), filePath: z.string(), altText: z.string().optional() },
    },
    safe(async ({ workspace: ws, artifactId, filePath, altText }) => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(await readFile(filePath))]), basename(filePath));
      if (altText) form.append("altText", altText);
      const res = await client.request<{ markdown: string; asset: unknown }>(`${base(ws, artifactId)}/assets`, {
        method: "POST",
        body: form,
      });
      return text(res.markdown);
    }),
  );

  return server;
}
