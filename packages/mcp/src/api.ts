export interface ScholiaConfig {
  apiUrl: string;
  token: string;
  workspace?: string;
}

/** Reads `--api-url`, `--token`, `--workspace` flags, falling back to SCHOLIA_* env vars. */
export function loadConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): ScholiaConfig {
  const flag = (name: string) => {
    const index = argv.indexOf(`--${name}`);
    if (index !== -1) return argv[index + 1];
    return argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  };
  return {
    apiUrl: flag("api-url") ?? env.SCHOLIA_API_URL ?? "http://localhost:8787",
    token: flag("token") ?? env.SCHOLIA_TOKEN ?? "",
    workspace: flag("workspace") ?? env.SCHOLIA_WORKSPACE,
  };
}

export class ScholiaApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Scholia API ${status}: ${body}`);
    this.name = "ScholiaApiError";
  }
}

export type Fetch = typeof fetch;

export class ScholiaClient {
  constructor(
    readonly config: ScholiaConfig,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  workspace(explicit?: string): string {
    const workspace = explicit ?? this.config.workspace;
    if (!workspace) throw new Error("workspace is required (pass it or start the server with --workspace)");
    return encodeURIComponent(workspace);
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${this.config.token}`);
    if (typeof init.body === "string") headers.set("content-type", "application/json");
    const res = await this.fetchImpl(new URL(path, this.config.apiUrl), { ...init, headers });
    if (!res.ok) throw new ScholiaApiError(res.status, await res.text());
    return (await res.json()) as T;
  }
}

export function text(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}
