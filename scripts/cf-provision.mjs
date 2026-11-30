#!/usr/bin/env node
/**
 * Idempotent Cloudflare provisioning used by the deploy job (never prints the API token).
 *
 *   node scripts/cf-provision.mjs r2-bucket     # creates the Worker's R2 bucket if missing
 *   node scripts/cf-provision.mjs pages-domain  # attaches CLOUDFLARE_PAGES_DOMAIN to the Pages project
 *                                               # and ensures a proxied CNAME to <project>.pages.dev
 *
 * Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, plus CLOUDFLARE_PAGES_PROJECT / CLOUDFLARE_PAGES_DOMAIN /
 * CLOUDFLARE_ZONE_NAME for `pages-domain`. The bucket name is read from apps/api/wrangler.deploy.json.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readJsonc } from "./cf-deploy-config.mjs";

const API = "https://api.cloudflare.com/client/v4";

/** Minimal Cloudflare API client; `fetchImpl` is injectable for tests. */
export function cloudflare(token, fetchImpl = fetch) {
  return async (method, route, body) => {
    const res = await fetchImpl(`${API}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok && json.success !== false, result: json.result, errors: json.errors ?? [] };
  };
}

function fail(what, res) {
  const detail = res.errors.map((e) => `${e.code}: ${e.message}`).join("; ") || `HTTP ${res.status}`;
  return new Error(`${what} failed (${detail})`);
}

export async function ensureR2Bucket(api, { accountId, bucket }) {
  const existing = await api("GET", `/accounts/${accountId}/r2/buckets/${bucket}`);
  if (existing.ok) return `R2 bucket ${bucket} already exists`;
  if (existing.status !== 404) throw fail(`Reading R2 bucket ${bucket} (is R2 enabled on the account?)`, existing);
  const created = await api("POST", `/accounts/${accountId}/r2/buckets`, { name: bucket });
  if (!created.ok) throw fail(`Creating R2 bucket ${bucket}`, created);
  return `Created R2 bucket ${bucket}`;
}

/**
 * Pages custom domains added via the API do not get a DNS record, so this also creates the proxied CNAME
 * the dashboard would. An existing record for the host is left untouched (only reported).
 */
export async function ensurePagesDomain(api, { accountId, project, domain, zoneName }) {
  const log = [];
  const projectRes = await api("GET", `/accounts/${accountId}/pages/projects/${project}`);
  if (!projectRes.ok) throw fail(`Reading Pages project ${project}`, projectRes);
  const target = projectRes.result.subdomain;

  const domainRes = await api("GET", `/accounts/${accountId}/pages/projects/${project}/domains/${domain}`);
  if (domainRes.ok) {
    log.push(`Pages domain ${domain} already attached (${domainRes.result?.status ?? "unknown"})`);
  } else {
    const added = await api("POST", `/accounts/${accountId}/pages/projects/${project}/domains`, { name: domain });
    if (!added.ok) throw fail(`Attaching ${domain} to Pages project ${project}`, added);
    log.push(`Attached ${domain} to Pages project ${project}`);
  }

  const zones = await api("GET", `/zones?name=${encodeURIComponent(zoneName)}`);
  const zoneId = zones.ok ? zones.result?.[0]?.id : undefined;
  if (!zoneId) throw fail(`Looking up zone ${zoneName}`, zones);
  const records = await api("GET", `/zones/${zoneId}/dns_records?name=${encodeURIComponent(domain)}`);
  if (!records.ok) throw fail(`Listing DNS records for ${domain}`, records);
  const existing = records.result ?? [];
  if (existing.length === 0) {
    const created = await api("POST", `/zones/${zoneId}/dns_records`, {
      type: "CNAME",
      name: domain,
      content: target,
      proxied: true,
      ttl: 1,
      comment: `Cloudflare Pages ${project}`,
    });
    if (!created.ok) throw fail(`Creating CNAME ${domain} -> ${target}`, created);
    log.push(`Created proxied CNAME ${domain} -> ${target}`);
  } else if (existing.some((r) => r.type === "CNAME" && r.content === target && r.proxied)) {
    log.push(`DNS ${domain} -> ${target} already in place`);
  } else {
    log.push(
      `::warning::DNS for ${domain} exists but is not a proxied CNAME to ${target}; left unchanged. ` +
        "Worker routes need it proxied, and Pages needs it to point at the project.",
    );
  }
  return log.join("\n");
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const api = cloudflare(required("CLOUDFLARE_API_TOKEN"));
    const accountId = required("CLOUDFLARE_ACCOUNT_ID");
    const command = process.argv[2];
    if (command === "r2-bucket") {
      const config = readJsonc(path.join(process.cwd(), "apps/api/wrangler.deploy.json"));
      for (const { bucket_name: bucket } of config.r2_buckets ?? []) {
        console.log(await ensureR2Bucket(api, { accountId, bucket }));
      }
    } else if (command === "pages-domain") {
      console.log(
        await ensurePagesDomain(api, {
          accountId,
          project: process.env.CLOUDFLARE_PAGES_PROJECT?.trim() || "scholia-web",
          domain: required("CLOUDFLARE_PAGES_DOMAIN"),
          zoneName: required("CLOUDFLARE_ZONE_NAME"),
        }),
      );
    } else {
      throw new Error("usage: cf-provision.mjs r2-bucket | pages-domain");
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
