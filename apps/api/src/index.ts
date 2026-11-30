import { Hono } from "hono";
import { cors } from "hono/cors";
import { type AppEnv, allowedOrigins, authenticate } from "./auth";
import { HttpError } from "./http";
import { assetRoutes } from "./routes/assets";
import { authRoutes, meRoutes } from "./routes/auth";
import { publicRoutes } from "./routes/public";
import { createWorkspaceRoute, workspaceRoutes } from "./routes/workspaces";

export { ArtifactCoordinator } from "./coordinator";

const app = new Hono<AppEnv>();

app.use(
  "*",
  cors({
    origin: (origin, c) => (allowedOrigins(c.env).includes(origin) ? origin : ""),
    credentials: true,
  }),
);

app.get("/health", (c) => c.json({ ok: true, service: "scholia-api" }));

app.use("/v1/*", authenticate);
app.route("/v1/auth", authRoutes);
app.route("/v1/me", meRoutes);
app.route("/v1/public", publicRoutes);
app.route("/v1/assets", assetRoutes);
app.route("/v1/workspaces", createWorkspaceRoute);
app.route("/v1/workspaces/:ws", workspaceRoutes);

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.code, ...err.details }, err.status);
  console.error(err);
  return c.json({ error: "internal_error" }, 500);
});

export default app;
