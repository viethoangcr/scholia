import type {
  ActivityEventRow,
  ActivityKind,
  AnchorKind,
  ArtifactRow,
  CommentMessageRow,
  CommentThreadRow,
  FolderRow,
  ReviewRequestRow,
  RevisionRow,
} from "./env";

/** Columns the list/detail SQL adds next to the base `artifacts` row. */
export interface ArtifactEnrichment {
  folder_name?: string | null;
  folder_color?: string | null;
  is_favorite?: number | null;
  last_seen_seq?: number | null;
  resolved_comment_count?: number | null;
  lines_added?: number | null;
  lines_deleted?: number | null;
  updated_by_name?: string | null;
  updated_by_type?: string | null;
  last_activity_kind?: ActivityKind | null;
  last_activity_summary?: string | null;
  last_activity_actor_name?: string | null;
  last_activity_actor_type?: string | null;
  last_activity_at?: number | null;
}

export function artifactDto(
  row: Partial<ArtifactRow> & Pick<ArtifactRow, "id" | "title" | "head_seq"> & ArtifactEnrichment,
  options: { activeEditors?: string[] } = {},
) {
  const lastSeenSeq = row.last_seen_seq ?? 0;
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
    resolvedCommentCount: row.resolved_comment_count ?? 0,
    isPublic: row.is_public === 1,
    publicSlug: row.public_slug ?? null,
    folderId: row.folder_id ?? null,
    folder:
      row.folder_id && row.folder_name
        ? { id: row.folder_id, name: row.folder_name, color: row.folder_color ?? null }
        : null,
    isFavorite: row.is_favorite === 1,
    unread: row.head_seq > lastSeenSeq,
    lastSeenSeq,
    createdBy: row.created_by,
    createdByType: row.created_by_type ?? "user",
    createdByName: row.created_by_name ?? null,
    updatedBy: row.updated_by ?? null,
    updatedByName: row.updated_by_name ?? null,
    updatedByType: row.updated_by_type ?? null,
    lastActivity: row.last_activity_kind
      ? {
          kind: row.last_activity_kind,
          summary: row.last_activity_summary ?? "",
          actorName: row.last_activity_actor_name ?? "",
          actorType: row.last_activity_actor_type ?? "user",
          at: row.last_activity_at ?? null,
        }
      : null,
    activeEditors: options.activeEditors ?? [],
    revisions: { linesAdded: row.lines_added ?? 0, linesDeleted: row.lines_deleted ?? 0 },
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
    choices: row.choices_json ? (JSON.parse(row.choices_json) as string[]) : null,
    answeredChoice: row.answered_choice,
    createdAt: row.created_at,
  };
}

export function threadDto(row: CommentThreadRow, messages: CommentMessageRow[] = []) {
  return {
    id: row.id,
    status: row.status,
    anchorKind: (row.anchor_kind ?? "range") as AnchorKind,
    anchorSeq: row.anchor_seq,
    startOffsetUtf16: row.start_offset_utf16,
    endOffsetUtf16: row.end_offset_utf16,
    sectionHeading: row.section_heading,
    quoteExact: row.quote_exact,
    quotePrefix: row.quote_prefix,
    quoteSuffix: row.quote_suffix,
    mentions: row.mentions_json ? (JSON.parse(row.mentions_json) as string[]) : [],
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
    linesAdded: row.lines_added,
    linesDeleted: row.lines_deleted,
    createdAt: row.created_at,
  };
}

export function folderDto(row: FolderRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    color: row.color,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function reviewRequestDto(row: ReviewRequestRow & { requested_by_name?: string | null }) {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    requestedBy: row.requested_by,
    requestedByName: row.requested_by_name ?? null,
    requestedOf: row.requested_of,
    status: row.status,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

export function activityDto(row: ActivityEventRow) {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    seq: row.seq,
    actorType: row.actor_type,
    actorId: row.actor_id,
    actorName: row.actor_name,
    kind: row.kind,
    summary: row.summary,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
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
