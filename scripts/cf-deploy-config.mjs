#!/usr/bin/env node
/**
 * Generates a gitignored Wrangler deploy config at apps/api/wrangler.deploy.json
 * from the committed wrangler.jsonc plus environment variables (local .env or CI secrets/vars).
 *
 * Keeps the real D1 database id, account id, and custom domains out of git.
 *
 * Routing (pick at most one):
 * - CLOUDFLARE_ROUTE_HOST + CLOUDFLARE_ZONE_NAME: same-origin topology. The Worker only claims
 *   `<host>/v1/*` and `<host>/health` as zone routes, so Pages can keep serving the rest of that host.
 * - CLOUDFLARE_CUSTOM_DOMAIN: the Worker owns the whole host (separate API hostname).
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PLACEHOLDER_DB_ID = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOSTNAME = /^[a-z0-9.-]+\.[a-z]{2,}$/i;
/** Paths the API Worker serves; everything else on a shared host belongs to Pages. */
export const API_ROUTE_PATHS = ["/v1/*", "/health"];

/** `||` semantics: CI passes unset GitHub vars as empty strings. */
function read(env, key) {
  return env[key]?.trim() || undefined;
}

/** Pure transform from the committed wrangler.jsonc object + env to the deploy config (throws on bad input). */
export function buildDeployConfig(base, env) {
  const config = structuredClone(base);
  const databaseId = read(env, "CLOUDFLARE_D1_DATABASE_ID");
  const routeHost = read(env, "CLOUDFLARE_ROUTE_HOST");
  const zoneName = read(env, "CLOUDFLARE_ZONE_NAME");
  const customDomain = read(env, "CLOUDFLARE_CUSTOM_DOMAIN");

  if (!databaseId || databaseId === PLACEHOLDER_DB_ID || !UUID.test(databaseId)) {
    throw new Error("CLOUDFLARE_D1_DATABASE_ID must be set to your Cloudflare D1 database UUID.");
  }
  if (routeHost && customDomain) {
    throw new Error("Set either CLOUDFLARE_ROUTE_HOST (zone routes) or CLOUDFLARE_CUSTOM_DOMAIN, not both.");
  }

  const workerName = read(env, "CLOUDFLARE_WORKER_NAME");
  if (workerName) config.name = workerName;

  if (routeHost) {
    if (!HOSTNAME.test(routeHost)) throw new Error("CLOUDFLARE_ROUTE_HOST must be a hostname (e.g. app.example.com).");
    if (!zoneName || !HOSTNAME.test(zoneName)) {
      throw new Error("CLOUDFLARE_ZONE_NAME must be set to the zone of CLOUDFLARE_ROUTE_HOST (e.g. example.com).");
    }
    if (routeHost !== zoneName && !routeHost.endsWith(`.${zoneName}`)) {
      throw new Error(`CLOUDFLARE_ROUTE_HOST ${routeHost} is not inside zone ${zoneName}.`);
    }
    config.routes = API_ROUTE_PATHS.map((p) => ({ pattern: `${routeHost}${p}`, zone_name: zoneName }));
    config.workers_dev = false;
  } else if (customDomain) {
    if (!HOSTNAME.test(customDomain)) {
      throw new Error("CLOUDFLARE_CUSTOM_DOMAIN must be a valid hostname (e.g. api.example.com).");
    }
    config.routes = [{ pattern: customDomain, custom_domain: true }];
    config.workers_dev = false;
  }

  // Same-origin deploys default the CORS/CSRF allowlist (and share links) to the shared host.
  const allowedOrigin =
    read(env, "ALLOWED_ORIGIN") ?? read(env, "WEB_URL") ?? (routeHost ? `https://${routeHost}` : undefined);
  if (allowedOrigin) config.vars = { ...config.vars, ALLOWED_ORIGIN: allowedOrigin };

  config.d1_databases = config.d1_databases.map((database) => ({
    ...database,
    database_name: read(env, "CLOUDFLARE_D1_DATABASE_NAME") || database.database_name,
    database_id: databaseId,
  }));
  return config;
}

export function readJsonc(file) {
  return JSON.parse(
    fs
      .readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, ""),
  );
}

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rootDir = process.cwd();
  loadDotEnv(path.join(rootDir, ".env"));
  let config;
  try {
    config = buildDeployConfig(readJsonc(path.join(rootDir, "apps/api/wrangler.jsonc")), process.env);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
  const outPath = path.join(rootDir, "apps/api/wrangler.deploy.json");
  fs.writeFileSync(outPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  console.log(`Generated ${path.relative(rootDir, outPath)} for ${config.name}`);
}
