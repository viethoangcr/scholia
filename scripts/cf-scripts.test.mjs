import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildDeployConfig, readJsonc } from "./cf-deploy-config.mjs";
import { ensurePagesDomain, ensureR2Bucket } from "./cf-provision.mjs";

const base = readJsonc(path.join(import.meta.dirname, "../apps/api/wrangler.jsonc"));
const DB = "11111111-1111-1111-1111-111111111111";

describe("cf-deploy-config", () => {
  it("emits zone routes for the same-origin topology and defaults ALLOWED_ORIGIN to the host", () => {
    const config = buildDeployConfig(base, {
      CLOUDFLARE_D1_DATABASE_ID: DB,
      CLOUDFLARE_ROUTE_HOST: "app.example.com",
      CLOUDFLARE_ZONE_NAME: "example.com",
      ALLOWED_ORIGIN: "",
      WEB_URL: "",
      CLOUDFLARE_CUSTOM_DOMAIN: "",
    });
    expect(config.routes).toEqual([
      { pattern: "app.example.com/v1/*", zone_name: "example.com" },
      { pattern: "app.example.com/health", zone_name: "example.com" },
    ]);
    expect(config.workers_dev).toBe(false);
    expect(config.vars.ALLOWED_ORIGIN).toBe("https://app.example.com");
    expect(config.d1_databases[0].database_id).toBe(DB);
    expect(base.d1_databases[0].database_id).toBe("00000000-0000-0000-0000-000000000000");
  });

  it("keeps the whole-host custom domain mode and WEB_URL precedence", () => {
    const config = buildDeployConfig(base, {
      CLOUDFLARE_D1_DATABASE_ID: DB,
      CLOUDFLARE_CUSTOM_DOMAIN: "api.example.com",
      WEB_URL: "https://app.example.com",
    });
    expect(config.routes).toEqual([{ pattern: "api.example.com", custom_domain: true }]);
    expect(config.vars.ALLOWED_ORIGIN).toBe("https://app.example.com");
    expect(buildDeployConfig(base, { CLOUDFLARE_D1_DATABASE_ID: DB }).routes).toBeUndefined();
  });

  it("rejects invalid combinations", () => {
    const env = { CLOUDFLARE_D1_DATABASE_ID: DB, CLOUDFLARE_ROUTE_HOST: "app.example.com" };
    expect(() => buildDeployConfig(base, env)).toThrow(/CLOUDFLARE_ZONE_NAME/);
    expect(() => buildDeployConfig(base, { ...env, CLOUDFLARE_ZONE_NAME: "other.com" })).toThrow(/not inside zone/);
    expect(() =>
      buildDeployConfig(base, {
        ...env,
        CLOUDFLARE_ZONE_NAME: "example.com",
        CLOUDFLARE_CUSTOM_DOMAIN: "a.example.com",
      }),
    ).toThrow(/not both/);
    expect(() => buildDeployConfig(base, {})).toThrow(/D1_DATABASE_ID/);
  });
});

/** Fake Cloudflare API: `routes` maps "METHOD /path" to [status, result]; records every call. */
function fakeApi(routes) {
  const calls = [];
  const api = async (method, route, body) => {
    calls.push({ method, route, body });
    const [status, result] = routes[`${method} ${route}`] ?? [404, null];
    return { status, ok: status < 300, result, errors: status < 300 ? [] : [{ code: status, message: "x" }] };
  };
  return { api, calls };
}

describe("cf-provision", () => {
  it("creates the R2 bucket only when missing", async () => {
    const missing = fakeApi({ "POST /accounts/acc/r2/buckets": [200, {}] });
    expect(await ensureR2Bucket(missing.api, { accountId: "acc", bucket: "b" })).toBe("Created R2 bucket b");
    const present = fakeApi({ "GET /accounts/acc/r2/buckets/b": [200, {}] });
    expect(await ensureR2Bucket(present.api, { accountId: "acc", bucket: "b" })).toMatch(/already exists/);
    expect(present.calls.map((c) => c.method)).toEqual(["GET"]);
    const disabled = fakeApi({ "GET /accounts/acc/r2/buckets/b": [403, null] });
    await expect(ensureR2Bucket(disabled.api, { accountId: "acc", bucket: "b" })).rejects.toThrow(/R2 enabled/);
  });

  const args = { accountId: "acc", project: "web", domain: "app.example.com", zoneName: "example.com" };
  const known = {
    "GET /accounts/acc/pages/projects/web": [200, { subdomain: "web.pages.dev" }],
    "GET /zones?name=example.com": [200, [{ id: "z1" }]],
  };

  it("attaches the Pages domain and creates the proxied CNAME on first deploy", async () => {
    const { api, calls } = fakeApi({
      ...known,
      "POST /accounts/acc/pages/projects/web/domains": [200, {}],
      "GET /zones/z1/dns_records?name=app.example.com": [200, []],
      "POST /zones/z1/dns_records": [200, {}],
    });
    const log = await ensurePagesDomain(api, args);
    expect(log).toContain("Attached app.example.com");
    expect(calls.find((c) => c.route === "/zones/z1/dns_records")?.body).toMatchObject({
      type: "CNAME",
      name: "app.example.com",
      content: "web.pages.dev",
      proxied: true,
    });
  });

  it("is a no-op on later deploys and never overwrites a foreign DNS record", async () => {
    const again = fakeApi({
      ...known,
      "GET /accounts/acc/pages/projects/web/domains/app.example.com": [200, { status: "active" }],
      "GET /zones/z1/dns_records?name=app.example.com": [
        200,
        [{ type: "CNAME", content: "web.pages.dev", proxied: true }],
      ],
    });
    expect(await ensurePagesDomain(again.api, args)).toMatch(/already attached \(active\)\nDNS .* already in place/);
    expect(again.calls.every((c) => c.method === "GET")).toBe(true);

    const foreign = fakeApi({
      ...known,
      "GET /accounts/acc/pages/projects/web/domains/app.example.com": [200, { status: "active" }],
      "GET /zones/z1/dns_records?name=app.example.com": [200, [{ type: "A", content: "192.0.2.1", proxied: true }]],
    });
    expect(await ensurePagesDomain(foreign.api, args)).toMatch(/::warning::/);
    expect(foreign.calls.every((c) => c.method === "GET")).toBe(true);
  });
});
