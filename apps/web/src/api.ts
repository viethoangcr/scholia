export const API_BASE_URL: string = import.meta.env.VITE_API_URL ?? "";

export type Role = "owner" | "editor" | "commenter" | "viewer";
export type EditMode = "readonly_comment" | "live_yjs";

export interface Message {
  id: string;
  threadId: string;
  authorType: "user" | "agent";
  authorId: string;
  authorName: string;
  bodyMarkdown: string;
  choices: string[] | null;
  answeredChoice: string | null;
  createdAt: number;
}

export interface Thread {
  id: string;
  status: "open" | "resolved" | "orphaned";
  anchorKind: "range" | "document";
  anchorSeq: number;
  startOffsetUtf16: number | null;
  endOffsetUtf16: number | null;
  sectionHeading: string | null;
  quoteExact: string | null;
  resolvedInSeq: number | null;
  createdByName: string;
  createdAt: number;
  updatedAt: number;
  messages: Message[];
}

export interface FolderSummary {
  id: string;
  name: string;
  color: string | null;
}

export interface Folder extends FolderSummary {
  workspaceId: string;
  position: number;
  createdAt: number;
  updatedAt: number;
  artifactCount?: number;
}

export interface ArtifactActivity {
  kind: string;
  summary: string;
  actorName: string;
  actorType: "agent" | "user";
  at: number | null;
}

export interface Artifact {
  id: string;
  title: string;
  slug: string;
  headSeq: number;
  editMode: EditMode;
  byteSize: number;
  openCommentCount: number;
  isPublic: boolean;
  publicSlug: string | null;
  updatedAt: number;
  updatedByName?: string | null;
  updatedByType?: "agent" | "user";
  createdByName?: string | null;
  createdByType?: "agent" | "user";
  /** UI/UX v2 enrichment (Boards 01–03). */
  resolvedCommentCount?: number;
  folderId?: string | null;
  folder?: FolderSummary | null;
  isFavorite?: boolean;
  unread?: boolean;
  lastSeenSeq?: number;
  lastActivity?: ArtifactActivity | null;
  activeEditors?: string[];
  revisions?: { linesAdded: number; linesDeleted: number };
}

export interface NeedItem {
  kind: "agent_question" | "orphaned_comment" | "review_request";
  artifactId: string;
  artifactTitle: string;
  artifactSlug: string;
  folderId: string | null;
  threadId?: string;
  anchorKind?: "range" | "document";
  quoteExact?: string | null;
  sectionHeading?: string | null;
  lastMessage?: string | null;
  choices?: string[] | null;
  reviewRequestId?: string;
  requestedByName?: string | null;
  updatedAt?: number;
  createdAt?: number;
}

export interface SearchResults {
  query: string;
  documents: { id: string; title: string; slug: string; folder_name: string | null; snippet: string }[];
  comments: {
    id: string;
    thread_id: string;
    body_markdown: string;
    author_name: string;
    author_type: "user" | "agent";
    artifact_id: string;
    artifact_title: string;
    artifact_slug: string;
  }[];
  agents: { id: string; name: string; role: string; kind: "agent" | "person" }[];
}

export interface ReviewRequest {
  id: string;
  artifactId: string;
  requestedBy: string;
  requestedByName: string | null;
  requestedOf: string;
  status: "pending" | "resolved" | "dismissed";
  createdAt: number;
  resolvedAt: number | null;
}

export interface ArtifactResponse {
  artifact: Artifact;
  urls: { workspace: string; public: string | null };
  contentMarkdown: string;
  comments: Thread[];
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  role: Role;
  members?: number;
  agents?: number;
}

export interface Me {
  user: { id: string; email: string; displayName: string };
  workspaces: Workspace[];
}

export interface Revision {
  id: string;
  seq: number;
  parentSeq: number;
  label: string | null;
  authorType: "user" | "agent" | "system";
  authorName: string;
  resolvedThreadIds: string[];
  storageTier: "do_sqlite" | "r2";
  byteSize: number;
  linesAdded?: number;
  linesDeleted?: number;
  createdAt: number;
}

export interface RevisionPayload extends Revision {
  markdownSnapshot: string;
  unifiedDiff: string;
}

export interface AgentToken {
  id: string;
  name: string;
  role: Role;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}

export interface Member {
  id: string;
  email: string;
  displayName: string;
  role: Role;
}

export interface AttentionItem {
  threadId: string;
  artifactId: string;
  artifactTitle: string;
  artifactSlug: string;
  kind: "orphaned" | "agent_question";
  quoteExact: string | null;
  lastMessage: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: Record<string, unknown>,
  ) {
    super(code);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  const res = await fetch(`${API_BASE_URL}${path}`, { ...init, headers, credentials: "include" });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, String(body.error ?? res.statusText), body);
  return body as T;
}

export const post = <T>(path: string, body: unknown) => api<T>(path, { method: "POST", body: JSON.stringify(body) });
export const patch = <T>(path: string, body: unknown) => api<T>(path, { method: "PATCH", body: JSON.stringify(body) });

export function artifactPath(ws: string, id: string): string {
  return `/v1/workspaces/${encodeURIComponent(ws)}/artifacts/${encodeURIComponent(id)}`;
}

export function wsUrl(path: string): string {
  const base = API_BASE_URL || window.location.origin;
  return `${base.replace(/^http/, "ws")}${path}`;
}

/** Agent-written Markdown references `/v1/assets/:id`; point it at the API origin when hosted separately. */
export function assetUrl(src: string): string {
  return src.startsWith("/v1/") ? `${API_BASE_URL}${src}` : src;
}

export async function uploadImage(ws: string, artifactId: string, file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("altText", file.name.replace(/\.[^.]+$/, ""));
  const res = await api<{ markdown: string }>(`${artifactPath(ws, artifactId)}/assets`, { method: "POST", body: form });
  return res.markdown;
}
