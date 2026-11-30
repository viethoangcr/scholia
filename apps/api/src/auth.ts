import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { sign, verify } from "hono/jwt";
import type { Env, Role, WorkspaceRow } from "./env";
import { sha256Hex } from "./lib/crypto";

export const SESSION_COOKIE = "scholia_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const TOKEN_TOUCH_INTERVAL_MS = 60_000;

export type Actor =
  | { type: "user"; id: string; name: string; email: string }
  | { type: "agent"; id: string; name: string; workspaceId: string; role: Exclude<Role, "owner"> };

export interface AppEnv {
  Bindings: Env;
  Variables: {
    actor: Actor | null;
    viaCookie: boolean;
    workspace: WorkspaceRow;
    role: Role | null;
  };
}

export type AppContext = Context<AppEnv>;

const ROLE_RANK: Record<Role, number> = { viewer: 0, commenter: 1, editor: 2, owner: 3 };

export function hasRole(role: Role | null, min: Role): boolean {
  return role !== null && ROLE_RANK[role] >= ROLE_RANK[min];
}

export function jwtSecret(env: Env): string {
  if (!env.JWT_SECRET) throw new Error("JWT_SECRET is not configured (set it in apps/api/.dev.vars)");
  return env.JWT_SECRET;
}

export async function issueSession(env: Env, user: { id: string; display_name: string; email: string }) {
  const now = Math.floor(Date.now() / 1000);
  return sign(
    { sub: user.id, name: user.display_name, email: user.email, iat: now, exp: now + SESSION_TTL_SECONDS },
    jwtSecret(env),
    "HS256",
  );
}

export function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGIN ?? "http://localhost:5173")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Lax when every allowed web origin is the API's own origin (same-origin deploy, or plain-HTTP dev):
 * the browser then never needs the cookie cross-site, and Lax adds CSRF defence in depth. A separate
 * web host (Pages -> Worker) needs SameSite=None, which browsers only accept with Secure.
 */
export function sessionSameSite(requestUrl: string, origins: string[]): "Lax" | "None" {
  const url = new URL(requestUrl);
  if (url.protocol !== "https:") return "Lax";
  return origins.every((origin) => origin === url.origin) ? "Lax" : "None";
}

/** Resolves the caller from an agent Bearer token or a local JWT session cookie. */
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("actor", null);
  c.set("viaCookie", false);

  const header = c.req.header("authorization");
  const bearer = header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (bearer) {
    const now = Date.now();
    const token = await c.env.DB.prepare(
      `SELECT id, workspace_id, name, role, last_used_at FROM agent_tokens
       WHERE token_sha256 = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
    )
      .bind(await sha256Hex(bearer), now)
      .first<{ id: string; workspace_id: string; name: string; role: Exclude<Role, "owner">; last_used_at: number }>();
    if (!token) return c.json({ error: "invalid_token" }, 401);
    c.set("actor", {
      type: "agent",
      id: token.id,
      name: token.name,
      workspaceId: token.workspace_id,
      role: token.role,
    });
    if (!token.last_used_at || now - token.last_used_at > TOKEN_TOUCH_INTERVAL_MS) {
      c.executionCtx.waitUntil(
        c.env.DB.prepare("UPDATE agent_tokens SET last_used_at = ? WHERE id = ?").bind(now, token.id).run(),
      );
    }
    return next();
  }

  const session = getCookie(c, SESSION_COOKIE);
  if (session) {
    try {
      const payload = await verify(session, jwtSecret(c.env), "HS256");
      c.set("actor", {
        type: "user",
        id: String(payload.sub),
        name: String(payload.name),
        email: String(payload.email),
      });
      c.set("viaCookie", true);
    } catch {
      // Expired or tampered cookie: treat as anonymous.
    }
  }

  // CSRF guard: cookie-authenticated mutations must come from an allowed origin (or same origin).
  const origin = c.req.header("origin");
  if (c.get("viaCookie") && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && origin) {
    if (origin !== new URL(c.req.url).origin && !allowedOrigins(c.env).includes(origin)) {
      return c.json({ error: "forbidden_origin" }, 403);
    }
  }
  return next();
};

/** Loads `:ws` (id or slug) and the caller's role in it; does not reject anonymous callers. */
export const workspaceAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ws = c.req.param("ws") ?? "";
  const actor = c.get("actor");
  const row = await c.env.DB.prepare(
    `SELECT w.id, w.slug, w.name, w.owner_id, w.created_at, m.role AS member_role
     FROM workspaces w
     LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ?
     WHERE w.id = ? OR w.slug = ?`,
  )
    .bind(actor?.type === "user" ? actor.id : "", ws, ws)
    .first<WorkspaceRow & { member_role: Role | null }>();
  if (!row) return c.json({ error: "not_found" }, 404);

  const { member_role, ...workspace } = row;
  c.set("workspace", workspace);
  if (actor?.type === "agent") c.set("role", actor.workspaceId === workspace.id ? actor.role : null);
  else c.set("role", member_role);
  return next();
};

/** 401 when anonymous, 404 when not a member (no existence leak), 403 when the role is too low. */
export function requireRole(min: Role, options: { humanOnly?: boolean } = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const actor = c.get("actor");
    if (!actor) return c.json({ error: "unauthorized" }, 401);
    const role = c.get("role");
    if (!role) return c.json({ error: "not_found" }, 404);
    if (!hasRole(role, min)) return c.json({ error: "forbidden", required: min }, 403);
    if (options.humanOnly && actor.type !== "user") return c.json({ error: "human_only" }, 403);
    return next();
  };
}

export function requireUser(c: AppContext): Extract<Actor, { type: "user" }> | null {
  const actor = c.get("actor");
  return actor?.type === "user" ? actor : null;
}
