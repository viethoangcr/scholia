import { exports } from "cloudflare:workers";

export const BASE = "http://example.com";

export interface Session {
  cookie: string;
  userId: string;
}

export async function call(path: string, init: RequestInit & { auth?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.auth?.startsWith("scholia_session=")) headers.set("cookie", init.auth);
  else if (init.auth) headers.set("authorization", `Bearer ${init.auth}`);
  if (init.body && typeof init.body === "string") headers.set("content-type", "application/json");
  return exports.default.fetch(`${BASE}${path}`, { ...init, headers });
}

export async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

let counter = 0;

export async function signup(name = "Hoang"): Promise<Session> {
  counter += 1;
  const res = await call("/v1/auth/signup", {
    method: "POST",
    body: JSON.stringify({
      email: `${name.toLowerCase()}-${counter}-${Date.now()}@example.com`,
      password: "password123",
      displayName: name,
    }),
  });
  if (res.status !== 201) throw new Error(`signup failed ${res.status} ${await res.text()}`);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const body = await json<{ user: { id: string } }>(res);
  return { cookie, userId: body.user.id };
}

export async function createWorkspace(session: Session, slug = `ws-${++counter}-${Date.now()}`) {
  const res = await call("/v1/workspaces", {
    method: "POST",
    auth: session.cookie,
    body: JSON.stringify({ slug, name: slug }),
  });
  if (res.status !== 201) throw new Error(`workspace failed ${res.status}`);
  return (await json<{ workspace: { id: string; slug: string } }>(res)).workspace;
}

export async function createToken(session: Session, ws: string, role = "editor", name = "Claude Architect Agent") {
  const res = await call(`/v1/workspaces/${ws}/tokens`, {
    method: "POST",
    auth: session.cookie,
    body: JSON.stringify({ name, role }),
  });
  if (res.status !== 201) throw new Error(`token failed ${res.status}`);
  return json<{ token: { id: string }; secret: string }>(res);
}

export interface ArtifactBody {
  artifact: {
    id: string;
    workspaceId: string;
    slug: string;
    headSeq: number;
    openCommentCount: number;
    resolvedCommentCount: number;
    isPublic: boolean;
    publicSlug: string | null;
    folderId: string | null;
    folder: { id: string; name: string; color: string | null } | null;
    isFavorite: boolean;
    unread: boolean;
    lastSeenSeq: number;
    createdByType: "user" | "agent";
    createdByName: string | null;
    lastActivity: { kind: string; summary: string; actorName: string; actorType: string } | null;
    activeEditors: string[];
    revisions: { linesAdded: number; linesDeleted: number };
  };
  contentMarkdown: string;
  annotatedMarkdown?: string;
  comments: Array<{
    id: string;
    status: string;
    anchorKind: "range" | "document";
    startOffsetUtf16: number | null;
    endOffsetUtf16: number | null;
    anchorSeq: number;
    quoteExact: string | null;
    sectionHeading: string | null;
    mentions: string[];
    resolvedInSeq: number | null;
    messages: Array<{ authorType: string; bodyMarkdown: string }>;
  }>;
}

export async function createArtifact(auth: string, ws: string, title: string, contentMarkdown: string) {
  const res = await call(`/v1/workspaces/${ws}/artifacts`, {
    method: "POST",
    auth,
    body: JSON.stringify({ title, contentMarkdown }),
  });
  if (res.status !== 201) throw new Error(`artifact failed ${res.status} ${await res.text()}`);
  return (await json<ArtifactBody>(res)).artifact;
}

export async function readArtifact(auth: string, ws: string, id: string, query = ""): Promise<ArtifactBody> {
  const res = await call(`/v1/workspaces/${ws}/artifacts/${id}${query}`, { auth });
  if (res.status !== 200) throw new Error(`read failed ${res.status}`);
  return json<ArtifactBody>(res);
}

export async function comment(auth: string, ws: string, id: string, body: Record<string, unknown>) {
  return call(`/v1/workspaces/${ws}/artifacts/${id}/comments`, { method: "POST", auth, body: JSON.stringify(body) });
}
