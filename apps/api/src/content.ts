import type { ArtifactRow, Env } from "./env";
import { byteLength, sha256Hex } from "./lib/crypto";

/** Bodies above this size overflow from D1 to R2 (spec §3.1). */
export const MAX_INLINE_BYTES = 1_000_000;

export interface StoredContent {
  content_storage: "d1_inline" | "r2_overflow";
  content_markdown: string;
  r2_overflow_key: string | null;
  content_sha256: string;
  byte_size: number;
}

/** Immutable per seq, so a failed D1 commit can never change what the committed head points at. */
export function overflowKey(workspaceId: string, artifactId: string, seq: number): string {
  return `blobs/${workspaceId}/${artifactId}/${seq}.md`;
}

/** Decides inline vs R2 storage for a new head body, writing the R2 object when it overflows. */
export async function storeContent(
  env: Env,
  workspaceId: string,
  artifactId: string,
  seq: number,
  markdown: string,
): Promise<StoredContent> {
  const byte_size = byteLength(markdown);
  const content_sha256 = await sha256Hex(markdown);
  if (byte_size <= MAX_INLINE_BYTES) {
    return {
      content_storage: "d1_inline",
      content_markdown: markdown,
      r2_overflow_key: null,
      content_sha256,
      byte_size,
    };
  }
  const key = overflowKey(workspaceId, artifactId, seq);
  await env.ASSETS_BUCKET.put(key, markdown, {
    httpMetadata: { contentType: "text/markdown; charset=utf-8" },
    sha256: content_sha256,
  });
  return { content_storage: "r2_overflow", content_markdown: "", r2_overflow_key: key, content_sha256, byte_size };
}

export async function readContent(
  env: Env,
  row: Pick<ArtifactRow, "content_storage" | "content_markdown" | "r2_overflow_key">,
): Promise<string> {
  if (row.content_storage !== "r2_overflow" || !row.r2_overflow_key) return row.content_markdown;
  const object = await env.ASSETS_BUCKET.get(row.r2_overflow_key);
  if (!object) throw new Error(`Missing R2 overflow body ${row.r2_overflow_key}`);
  return object.text();
}
