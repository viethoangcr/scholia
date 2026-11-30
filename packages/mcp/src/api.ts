const API_URL = process.env.SCHOLIA_API_URL ?? "http://localhost:8787";
const TOKEN = process.env.SCHOLIA_TOKEN ?? "";

export class ScholiaApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Scholia API ${status}: ${body}`);
    this.name = "ScholiaApiError";
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(new URL(path, API_URL), {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...init.headers,
    },
  });

  if (!res.ok) throw new ScholiaApiError(res.status, await res.text());
  return (await res.json()) as T;
}

export function text(value: unknown) {
  return {
    content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
  };
}
