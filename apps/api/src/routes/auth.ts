import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { type AppContext, type AppEnv, issueSession, requireUser, SESSION_COOKIE, SESSION_TTL_SECONDS } from "../auth";
import type { UserRow } from "../env";
import { HttpError, parseJson } from "../http";
import { hashPassword, verifyPassword } from "../lib/crypto";
import { uuidv7 } from "../lib/ids";

const signupSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(8).max(256),
  displayName: z.string().trim().min(1).max(80),
});

const loginSchema = z.object({ email: z.email(), password: z.string().min(1).max(256) });

async function startSession(c: AppContext, user: Pick<UserRow, "id" | "display_name" | "email">) {
  const secure = new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE, await issueSession(c.env, user), {
    httpOnly: true,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
    // Cross-site (Pages -> Worker) needs SameSite=None over HTTPS; local dev stays Lax over HTTP.
    sameSite: secure ? "None" : "Lax",
    secure,
  });
  return { id: user.id, email: user.email, displayName: user.display_name };
}

export const authRoutes = new Hono<AppEnv>()
  .post("/signup", async (c) => {
    const body = await parseJson(c, signupSchema);
    const now = Date.now();
    const user = { id: uuidv7(now), email: body.email.toLowerCase(), display_name: body.displayName };
    const result = await c.env.DB.prepare(
      `INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING`,
    )
      .bind(user.id, user.email, user.display_name, await hashPassword(body.password), now, now)
      .run();
    if (result.meta.changes === 0) throw new HttpError(409, "email_taken");
    return c.json({ user: await startSession(c, user) }, 201);
  })
  .post("/login", async (c) => {
    const body = await parseJson(c, loginSchema);
    const user = await c.env.DB.prepare(
      "SELECT id, email, display_name, password_hash FROM users WHERE email = ? AND auth_provider = 'local'",
    )
      .bind(body.email)
      .first<UserRow>();
    if (!user || !(await verifyPassword(body.password, user.password_hash))) {
      throw new HttpError(401, "invalid_credentials");
    }
    return c.json({ user: await startSession(c, user) });
  })
  .post("/logout", (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

export const meRoutes = new Hono<AppEnv>().get("/", async (c) => {
  const user = requireUser(c);
  if (!user) throw new HttpError(401, "unauthorized");
  const { results } = await c.env.DB.prepare(
    `SELECT w.id, w.slug, w.name, m.role FROM workspace_members m
     JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.name`,
  )
    .bind(user.id)
    .all<{ id: string; slug: string; name: string; role: string }>();
  return c.json({ user: { id: user.id, email: user.email, displayName: user.name }, workspaces: results });
});
