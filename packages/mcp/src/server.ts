import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ScholiaApiError, type ScholiaClient, text } from "./api.js";

interface Thread {
  id: string;
  status: string;
  anchorKind: "range" | "document";
  sectionHeading: string | null;
  quoteExact: string | null;
  messages: {
    authorType: string;
    authorName: string;
    bodyMarkdown: string;
    choices: string[] | null;
    answeredChoice: string | null;
  }[];
}

interface ArtifactResponse {
  artifact: {
    id: string;
    title: string;
    headSeq: number;
    openCommentCount: number;
    editMode: string;
    folder: { id: string; name: string } | null;
    isFavorite: boolean;
    unread: boolean;
  };
  urls: { workspace: string; public: string | null };
  contentMarkdown: string;
  annotatedMarkdown?: string;
  comments: Thread[];
}

interface ListItem {
  id: string;
  title: string;
  slug: string;
  headSeq: number;
  openCommentCount: number;
  editMode: string;
  folder: { id: string; name: string } | null;
  isFavorite: boolean;
  unread: boolean;
  updatedByName: string | null;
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

function describeThread(thread: Thread) {
  return {
    id: thread.id,
    status: thread.status,
    anchorKind: thread.anchorKind,
    sectionHeading: thread.sectionHeading,
    quoteExact: thread.quoteExact,
    messages: thread.messages.map((message) => ({
      author: `${message.authorName} (${message.authorType})`,
      body: message.bodyMarkdown,
      ...(message.choices ? { choices: message.choices } : {}),
      ...(message.answeredChoice ? { answeredChoice: message.answeredChoice } : {}),
    })),
  };
}

/** Registers the six agent-loop tools from spec §7.2 against a Scholia API client. */
export function createScholiaServer(client: ScholiaClient): McpServer {
  const server = new McpServer({ name: "scholia", version: "0.3.0" });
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
      description:
        "Lists artifacts in a workspace, newest activity first. Filter by folder, unreadOnly, needsAgent (an agent is " +
        "waiting on a human answer) or onlyWithOpenComments to find documents awaiting action.",
      inputSchema: {
        workspace,
        onlyWithOpenComments: z.boolean().optional(),
        folder: z.string().optional().describe("Folder id or name"),
        unreadOnly: z.boolean().optional(),
        needsAgent: z.boolean().optional(),
      },
    },
    safe(async ({ workspace: ws, onlyWithOpenComments, folder, unreadOnly, needsAgent }) => {
      const params = new URLSearchParams();
      if (onlyWithOpenComments) params.set("onlyWithOpenComments", "true");
      if (folder) params.set("folder", folder);
      if (unreadOnly) params.set("unreadOnly", "true");
      if (needsAgent) params.set("needsAgent", "true");
      const query = params.size > 0 ? `?${params.toString()}` : "";
      const res = await client.request<{ artifacts: ListItem[] }>(`${base(ws)}${query}`);
      return text(
        res.artifacts.map(
          ({ id, title, slug, headSeq, openCommentCount, editMode, folder: f, isFavorite, unread }) => ({
            id,
            title,
            slug,
            headSeq,
            openCommentCount,
            editMode,
            folder: f?.name ?? null,
            isFavorite,
            unread,
          }),
        ),
      );
    }),
  );

  server.registerTool(
    "artifact_read",
    {
      title: "Read artifact",
      description:
        "Reads artifact Markdown plus headSeq (use it as baseSeq for artifact_patch). By default every passage with an " +
        'open human comment is wrapped in <!-- @comment_start[id="thr_…"] --> … markers, and whole-document comments ' +
        "appear in one <!-- @document_comments --> header block, including any choice chips and the answer picked.",
      inputSchema: { workspace, artifactId: z.string(), includeOpenComments: z.boolean().optional().default(true) },
    },
    safe(async ({ workspace: ws, artifactId, includeOpenComments }) => {
      const res = await client.request<ArtifactResponse>(
        `${base(ws, artifactId)}${includeOpenComments ? "?include_inline_comments=true&comments=open" : ""}`,
      );
      const documentThreads = res.comments.filter((thread) => thread.anchorKind === "document");
      const header = [
        `artifactId: ${res.artifact.id}`,
        `title: ${res.artifact.title}`,
        `headSeq: ${res.artifact.headSeq}`,
        `openComments: ${res.artifact.openCommentCount}`,
        `documentComments: ${documentThreads.length}`,
        `folder: ${res.artifact.folder?.name ?? "none"}`,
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
        "comment anchors and bumps headSeq once. Prefer targetCommentId to rewrite commented text. Whole-document " +
        "threads have no anchor: reply to or resolve them by threadId only.",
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
      description:
        "Publishes a new Markdown artifact, optionally into a folder, and returns its workspace and public URLs.",
      inputSchema: {
        workspace,
        title: z.string(),
        contentMarkdown: z.string(),
        isPublic: z.boolean().optional(),
        folder: z.string().optional().describe("Folder id or name"),
      },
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
        "Lists, creates, replies to, resolves or asks in comment threads without editing the body. Set " +
        'anchor: "document" to message everyone on the document (no quote). "ask" posts a question with choice ' +
        "chips the human can pick, which then shows as answered on your next artifact_read.",
      inputSchema: {
        workspace,
        artifactId: z.string(),
        action: z.enum(["list", "reply", "resolve", "create", "ask"]),
        threadId: z.string().optional(),
        bodyMarkdown: z.string().optional(),
        quoteExact: z.string().optional(),
        anchor: z.enum(["range", "document"]).optional(),
        choices: z.array(z.string()).optional().describe("Two to six options for the human (action: ask)"),
        mentions: z.array(z.string()).optional().describe("Agent or person names to notify"),
      },
    },
    safe(
      async ({ workspace: ws, artifactId, action, threadId, bodyMarkdown, quoteExact, anchor, choices, mentions }) => {
        const path = `${base(ws, artifactId)}/comments`;
        if (action === "list") {
          const res = await client.request<{ headSeq: number; comments: Thread[] }>(path);
          return text({ headSeq: res.headSeq, threads: res.comments.map(describeThread) });
        }
        if (action === "create" || action === "ask") {
          if (!bodyMarkdown) throw new Error(`${action} needs bodyMarkdown`);
          if (action === "ask" && (!choices || choices.length < 2)) {
            throw new Error("ask needs at least two choices");
          }
          const payload: Record<string, unknown> = { bodyMarkdown };
          if (anchor === "document" || (!quoteExact && action === "ask")) {
            payload.anchorKind = "document";
          } else if (quoteExact) {
            payload.anchorKind = "range";
            payload.quoteExact = quoteExact;
          } else {
            throw new Error('create needs quoteExact, or anchor: "document"');
          }
          if (choices?.length) payload.choices = choices;
          if (mentions?.length) payload.mentions = mentions;
          return text(await client.request(path, { method: "POST", body: JSON.stringify(payload) }));
        }
        if (!threadId) throw new Error(`${action} needs threadId`);
        return text(
          await client.request(`${path}/${encodeURIComponent(threadId)}`, {
            method: "PATCH",
            body: JSON.stringify({ action, bodyMarkdown }),
          }),
        );
      },
    ),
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
