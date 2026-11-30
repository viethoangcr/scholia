#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { api, text } from "./api.js";

const server = new McpServer({ name: "scholia", version: "0.1.0" });

const patchOperationSchema = z.object({
  type: z.enum(["replace_comment", "replace_section", "replace_text", "append"]),
  targetCommentId: z.string().optional(),
  targetHeading: z.string().optional(),
  find: z.string().optional(),
  content: z.string(),
});

const commentActionSchema = z.object({
  threadId: z.string(),
  action: z.enum(["reply", "resolve", "reopen"]),
  bodyMarkdown: z.string().optional(),
});

server.registerTool(
  "artifact_list",
  {
    title: "List artifacts",
    description: "Lists artifacts in a workspace. Filter to artifacts with open human comments awaiting action.",
    inputSchema: {
      workspace: z.string().describe("Workspace id or slug"),
      onlyWithOpenComments: z.boolean().optional(),
    },
  },
  async ({ workspace, onlyWithOpenComments }) => {
    const query = onlyWithOpenComments ? "?onlyWithOpenComments=true" : "";
    return text(await api(`/v1/workspaces/${workspace}/artifacts${query}`));
  },
);

server.registerTool(
  "artifact_read",
  {
    title: "Read artifact",
    description:
      "Reads artifact Markdown. By default returns inline <!-- @comment_start --> markers around passages with open human comments.",
    inputSchema: {
      workspace: z.string(),
      artifactId: z.string(),
      includeOpenComments: z.boolean().optional().default(true),
    },
  },
  async ({ workspace, artifactId, includeOpenComments }) => {
    const query = includeOpenComments ? "?include_inline_comments=true" : "";
    return text(await api(`/v1/workspaces/${workspace}/artifacts/${artifactId}${query}`));
  },
);

server.registerTool(
  "artifact_patch",
  {
    title: "Patch artifact",
    description:
      "Atomically applies text operations and comment actions (reply/resolve), shifting remaining comment anchors. Requires the headSeq the agent based its edits on.",
    inputSchema: {
      workspace: z.string(),
      artifactId: z.string(),
      baseSeq: z.number().int().positive(),
      summaryLabel: z.string(),
      operations: z.array(patchOperationSchema),
      commentActions: z.array(commentActionSchema).optional(),
    },
  },
  async ({ workspace, artifactId, ...payload }) => {
    return text(
      await api(`/v1/workspaces/${workspace}/artifacts/${artifactId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
  },
);

server.registerTool(
  "artifact_create",
  {
    title: "Create artifact",
    description: "Publishes a new Markdown artifact and returns its workspace and public URLs.",
    inputSchema: {
      workspace: z.string(),
      title: z.string(),
      contentMarkdown: z.string(),
      isPublic: z.boolean().optional(),
    },
  },
  async ({ workspace, ...payload }) => {
    return text(
      await api(`/v1/workspaces/${workspace}/artifacts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
  },
);

server.registerTool(
  "artifact_comments",
  {
    title: "Manage comments",
    description: "Lists, replies to, resolves, or creates a comment thread without editing the document body.",
    inputSchema: {
      workspace: z.string(),
      artifactId: z.string(),
      action: z.enum(["list", "reply", "resolve", "create"]),
      threadId: z.string().optional(),
      bodyMarkdown: z.string().optional(),
      quoteExact: z.string().optional(),
    },
  },
  async ({ workspace, artifactId, action, threadId, ...payload }) => {
    const path = threadId
      ? `/v1/workspaces/${workspace}/artifacts/${artifactId}/comments/${threadId}`
      : `/v1/workspaces/${workspace}/artifacts/${artifactId}/comments`;

    return text(
      await api(path, {
        method: action === "list" ? "GET" : "POST",
        headers: { "content-type": "application/json" },
        body: action === "list" ? undefined : JSON.stringify({ action, ...payload }),
      }),
    );
  },
);

server.registerTool(
  "artifact_upload_image",
  {
    title: "Upload image",
    description: "Uploads a local image to R2 and returns a Markdown image reference.",
    inputSchema: {
      workspace: z.string(),
      artifactId: z.string(),
      filePath: z.string(),
      altText: z.string().optional(),
    },
  },
  async ({ workspace, artifactId, filePath, altText }) => {
    const [{ readFile }, { basename }] = await Promise.all([
      import("node:fs/promises"),
      import("node:path"),
    ]);
    const data = await readFile(filePath);

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(data)]), basename(filePath));
    if (altText) form.append("altText", altText);

    return text(
      await api(`/v1/workspaces/${workspace}/artifacts/${artifactId}/assets`, {
        method: "POST",
        body: form,
      }),
    );
  },
);

await server.connect(new StdioServerTransport());
