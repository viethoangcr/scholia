import type { ArtifactRow, CommentMessageRow, CommentThreadRow, RevisionRow } from "./env";

export function artifactDto(row: Partial<ArtifactRow> & Pick<ArtifactRow, "id" | "title" | "head_seq">) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    slug: row.slug,
    headSeq: row.head_seq,
    editMode: row.edit_mode,
    contentStorage: row.content_storage,
    byteSize: row.byte_size,
    contentSha256: row.content_sha256,
    openCommentCount: row.open_comment_count,
    isPublic: row.is_public === 1,
    publicSlug: row.public_slug ?? null,
    createdBy: row.created_by,
    updatedBy: row.updated_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function messageDto(row: CommentMessageRow) {
  return {
    id: row.id,
    threadId: row.thread_id,
    authorType: row.author_type,
    authorId: row.author_id,
    authorName: row.author_name,
    bodyMarkdown: row.body_markdown,
    createdAt: row.created_at,
  };
}

export function threadDto(row: CommentThreadRow, messages: CommentMessageRow[] = []) {
  return {
    id: row.id,
    status: row.status,
    anchorSeq: row.anchor_seq,
    startOffsetUtf16: row.start_offset_utf16,
    endOffsetUtf16: row.end_offset_utf16,
    sectionHeading: row.section_heading,
    quoteExact: row.quote_exact,
    quotePrefix: row.quote_prefix,
    quoteSuffix: row.quote_suffix,
    resolvedBy: row.resolved_by,
    resolvedInSeq: row.resolved_in_seq,
    resolvedAt: row.resolved_at,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messages: messages.map(messageDto),
  };
}

export type ThreadDto = ReturnType<typeof threadDto>;

export function revisionDto(row: RevisionRow) {
  return {
    id: row.id,
    seq: row.seq,
    parentSeq: row.parent_seq,
    label: row.label,
    authorType: row.author_type,
    authorId: row.author_id,
    authorName: row.author_name,
    resolvedThreadIds: JSON.parse(row.resolved_thread_ids_json) as string[],
    storageTier: row.storage_tier,
    byteSize: row.byte_size,
    contentSha256: row.content_sha256,
    createdAt: row.created_at,
  };
}

export function groupMessages(messages: CommentMessageRow[]): Map<string, CommentMessageRow[]> {
  const byThread = new Map<string, CommentMessageRow[]>();
  for (const message of messages) {
    const list = byThread.get(message.thread_id) ?? [];
    list.push(message);
    byThread.set(message.thread_id, list);
  }
  return byThread;
}
