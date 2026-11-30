#!/usr/bin/env node
/**
 * Generates a gitignored Wrangler deploy config at apps/api/wrangler.deploy.json
 * from the committed wrangler.jsonc plus environment variables (local .env or CI secrets/vars).
 *
 * Keeps the real D1 database id, account id, and custom domains out of git.
 */
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const envFile = path.join(rootDir, ".env");

if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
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

const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID?.trim();
const databaseName = process.env.CLOUDFLARE_D1_DATABASE_NAME?.trim();
const workerName = process.env.CLOUDFLARE_WORKER_NAME?.trim();
const customDomain = process.env.CLOUDFLARE_CUSTOM_DOMAIN?.trim();
// `||` not `??`: CI passes unset GitHub vars as empty strings.
const allowedOrigin = (process.env.ALLOWED_ORIGIN || process.env.WEB_URL)?.trim();

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!databaseId || databaseId === "00000000-0000-0000-0000-000000000000" || !uuidRegex.test(databaseId)) {
  console.error("Error: CLOUDFLARE_D1_DATABASE_ID must be set to your Cloudflare D1 database UUID.");
  process.exit(1);
}

const configPath = path.join(rootDir, "apps/api/wrangler.jsonc");
const raw = fs
  .readFileSync(configPath, "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");
const config = JSON.parse(raw);

if (workerName) config.name = workerName;
if (customDomain) {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(customDomain)) {
    console.error("Error: CLOUDFLARE_CUSTOM_DOMAIN must be a valid hostname (e.g. api.example.com).");
    process.exit(1);
  }
  config.routes = [{ pattern: customDomain, custom_domain: true }];
  config.workers_dev = false;
}

if (allowedOrigin) {
  config.vars = { ...config.vars, ALLOWED_ORIGIN: allowedOrigin };
}

config.d1_databases = config.d1_databases.map((database) => ({
  ...database,
  database_name: databaseName || database.database_name,
  database_id: databaseId,
}));

const outPath = path.join(rootDir, "apps/api/wrangler.deploy.json");
fs.writeFileSync(outPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
console.log(`Generated ${path.relative(rootDir, outPath)} for ${config.name}`);
