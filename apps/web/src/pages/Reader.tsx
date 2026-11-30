import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  History as HistoryIcon,
  MessageSquare,
  Pencil,
  Share2,
  Sparkles,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  type ArtifactResponse,
  api,
  artifactPath,
  type Me,
  patch,
  post,
  type Thread,
  type Workspace,
} from "../api";
import { type LiveEvent, useLiveEvents } from "../reader/live";
import { MarkdownView } from "../reader/MarkdownView";
import { outline } from "../reader/pipeline";
import { type SourceSelection, selectionToSource } from "../reader/selection";
import { Link, navigate } from "../router";
import { Avatar, Badge, formatBytes, timeAgo } from "../ui";

const SharePopover = lazy(() => import("./SharePopover").then((m) => ({ default: m.SharePopover })));

type Tab = "open" | "resolved" | "all";

interface Toast {
  from: number;
  to: number;
  text: string;
}

export function Reader({ ws, id, me }: { ws: string; id: string; me: Me }) {
  const [data, setData] = useState<ArtifactResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [tab, setTab] = useState<Tab>("open");
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [selection, setSelection] = useState<SourceSelection | null>(null);
  const [draft, setDraft] = useState<{ selection: SourceSelection; askAgent: boolean } | null>(null);
  const [agentStatus, setAgentStatus] = useState<{ actorName: string; heading: string | null } | null>(null);
  const [presence, setPresence] = useState<{ viewers: number; people: string[] }>({ viewers: 0, people: [] });
  const [toast, setToast] = useState<Toast | null>(null);
  const [sharing, setSharing] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const docRef = useRef<HTMLDivElement>(null);
  const path = artifactPath(ws, id);

  const load = useCallback(
    () =>
      api<ArtifactResponse>(path)
        .then((res) => {
          setData(res);
          setError(null);
          return res;
        })
        .catch((err: unknown) => {
          setError(err instanceof ApiError ? err.code : String(err));
          return null;
        }),
    [path],
  );
  useEffect(() => {
    void load();
    api<{ workspace: Workspace }>(`/v1/workspaces/${ws}`).then((r) => setWorkspace(r.workspace));
  }, [load, ws]);

  const onEvent = useCallback(
    (event: LiveEvent) => {
      const p = event.payload;
      if (event.type === "presence") {
        setPresence({ viewers: Number(p.viewers ?? 0), people: (p.people as string[]) ?? [] });
      } else if (event.type === "agent_status" && p.state === "patching") {
        const headings = (p.headingPaths as (string[] | null)[] | undefined)?.find(Boolean);
        setAgentStatus({ actorName: String(p.actorName), heading: headings?.at(-1) ?? null });
      } else if (event.type === "artifact_patched") {
        setAgentStatus(null);
        const before = data?.artifact.headSeq ?? 0;
        void load().then(() => {
          const resolved = (p.resolvedThreadIds as string[] | undefined)?.length ?? 0;
          setToast({
            from: before,
            to: Number(p.headSeq),
            text: `${String(p.actorName)}${resolved ? ` resolved ${resolved} comment${resolved > 1 ? "s" : ""}` : " updated the document"}${p.summaryLabel ? `: “${String(p.summaryLabel)}”` : ""}`,
          });
        });
      } else {
        void load();
      }
    },
    [data?.artifact.headSeq, load],
  );
  const { connected } = useLiveEvents(data ? `${path}/ws` : null, onEvent);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);

  const source = data?.contentMarkdown ?? "";
  const openThreads = useMemo(() => (data?.comments ?? []).filter((t) => t.status === "open"), [data]);
  const highlights = useMemo(
    () => openThreads.map((t) => ({ id: t.id, start: t.startOffsetUtf16, end: t.endOffsetUtf16 })),
    [openThreads],
  );
  const headings = useMemo(() => outline(source).filter((h) => h.depth <= 3), [source]);
  const canComment = workspace && workspace.role !== "viewer";
  const canEdit = workspace && (workspace.role === "owner" || workspace.role === "editor");

  if (error) return <div className="center error">Could not open artifact: {error}</div>;
  if (!data) return <div className="center muted">Loading…</div>;
  const { artifact } = data;
  const threads = (data.comments ?? []).filter((t) =>
    tab === "all" ? true : tab === "open" ? t.status === "open" : t.status !== "open",
  );
  const resolvedCount = data.comments.filter((t) => t.status !== "open").length;
  const words = source.split(/\s+/).filter(Boolean).length;
  const hasTitleHeading = /^\s*# /.test(source);

  const countIn = (offset: number, nextOffset: number) =>
    openThreads.filter((t) => t.startOffsetUtf16 >= offset && t.startOffsetUtf16 < nextOffset).length;

  async function startEdit() {
    await post(`${path}/edit-mode`, { mode: "live_yjs" });
    navigate(`/w/${ws}/a/${id}/edit`);
  }

  return (
    <div className="reader">
      <header className="topbar">
        <Link href={`/w/${ws}`} className="crumb">
          <span className="doc-icon" aria-hidden="true" />
          <strong>{workspace?.name ?? ws}</strong>
        </Link>
        <span className="muted">/</span>
        <h1 className="topbar-title">{artifact.title}</h1>
        <div className="row wrap">
          <span className="seq-badge mono">seq {artifact.headSeq}</span>
          <span className={`live-badge ${connected ? "" : "off"}`}>
            <span className="pulse-dot" />
            {connected ? `Live · ${Math.max(1, presence.viewers)} viewing` : "Offline"}
          </span>
          <span className="avatars">
            {presence.people.slice(0, 4).map((name) => (
              <Avatar key={name} name={name} />
            ))}
          </span>
          <Link href={`/w/${ws}/a/${id}/history`} className="button ghost">
            <HistoryIcon size={16} /> History
          </Link>
          <span className="popover-anchor">
            <button type="button" className="button ghost" onClick={() => setSharing((s) => !s)}>
              <Share2 size={16} /> Share
            </button>
            {sharing ? (
              <Suspense fallback={null}>
                <SharePopover ws={ws} data={data} onClose={() => setSharing(false)} onChanged={() => void load()} />
              </Suspense>
            ) : null}
          </span>
          <button type="button" className="button ghost sheet-toggle" onClick={() => setSheetOpen(true)}>
            <MessageSquare size={16} /> {openThreads.length}
          </button>
          {canEdit ? (
            <button type="button" className="button dark" onClick={() => void startEdit()}>
              <Pencil size={16} /> Edit manually
            </button>
          ) : null}
        </div>
      </header>

      {agentStatus ? (
        <div className="live-banner" role="status">
          <span className="pulse-dot blue" />
          <strong>{agentStatus.actorName}</strong> is patching
          {agentStatus.heading ? <span className="mono"> § {agentStatus.heading.replace(/^#+\s*/, "")}</span> : null} —
          the page will update in place, your scroll position and draft comments are kept.
        </div>
      ) : null}
      {artifact.editMode === "live_yjs" ? (
        <div className="live-banner amber" role="status">
          Someone is editing manually. You keep reading seq {artifact.headSeq} until they finish.
        </div>
      ) : null}

      <div className="reader-body">
        <nav className="outline" aria-label="Outline">
          <div className="eyebrow">Outline</div>
          <ul>
            {headings.map((h, i) => {
              const count = countIn(h.offset, headings[i + 1]?.offset ?? Number.POSITIVE_INFINITY);
              const editing = agentStatus?.heading && h.text === agentStatus.heading.replace(/^#+\s*/, "");
              return (
                <li key={`${h.offset}`} style={{ paddingLeft: (h.depth - 1) * 8 }}>
                  <a
                    href={`#h-${h.offset}`}
                    className={editing ? "editing" : count ? "has-comments" : ""}
                    onClick={(e) => {
                      e.preventDefault();
                      docRef.current
                        ?.querySelector(`[data-utf16-start="${h.offset}"]`)
                        ?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                  >
                    <span>{h.text}</span>
                    {editing ? (
                      <span className="tag blue">editing</span>
                    ) : count ? (
                      <span className="tag amber">{count}</span>
                    ) : null}
                  </a>
                </li>
              );
            })}
          </ul>
          <div className="outline-meta">
            <span>
              Updated {timeAgo(artifact.updatedAt)}
              {artifact.updatedByName ? ` by ${artifact.updatedByName}` : ""}
            </span>
            <span className="mono">
              {formatBytes(artifact.byteSize)} · {words.toLocaleString()} words
            </span>
          </div>
        </nav>

        <article className="document card" ref={docRef}>
          <div className="row wrap gap-sm">
            <Badge>seq {artifact.headSeq}</Badge>
            <Badge>{artifact.editMode === "live_yjs" ? "Editing in progress" : "Read & comment mode"}</Badge>
            {artifact.isPublic ? <Badge tone="blue">Public</Badge> : null}
          </div>
          {hasTitleHeading ? null : <h1 className="doc-title">{artifact.title}</h1>}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: selection commenting is pointer-driven; threads stay keyboard reachable */}
          <div
            onMouseUp={() => {
              if (!canComment || !docRef.current) return;
              setSelection(selectionToSource(window.getSelection(), docRef.current, source));
            }}
          >
            <MarkdownView
              source={source}
              highlights={highlights}
              activeThreadId={activeThread}
              onAnchorClick={(threadId) => {
                setActiveThread(threadId);
                setTab("open");
                setSheetOpen(true);
                document.getElementById(`thread-${threadId}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
              }}
            />
          </div>
          {selection ? (
            <div
              className="selection-pill"
              style={{ top: selection.rect.top - 48, left: selection.rect.left + selection.rect.width / 2 }}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setDraft({ selection, askAgent: false });
                  setSelection(null);
                  setSheetOpen(true);
                }}
              >
                <MessageSquare size={14} /> Add comment
              </button>
              <button
                type="button"
                className="primary"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setDraft({ selection, askAgent: true });
                  setSelection(null);
                  setSheetOpen(true);
                }}
              >
                <Sparkles size={14} /> Ask agent
              </button>
            </div>
          ) : null}
        </article>

        <aside className={`comment-rail ${sheetOpen ? "sheet-open" : ""}`}>
          <SheetNav
            threads={openThreads}
            activeId={activeThread}
            onSelect={(threadId) => {
              setActiveThread(threadId);
              setTab("open");
              docRef.current
                ?.querySelector(`mark[data-thread-id~="${threadId}"]`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
              document.getElementById(`thread-${threadId}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }}
            onClose={() => setSheetOpen(false)}
          />
          <HandOff ws={ws} artifact={artifact.slug} count={openThreads.length} />
          <div className="segmented">
            <button type="button" aria-pressed={tab === "open"} onClick={() => setTab("open")}>
              Open · {openThreads.length}
            </button>
            <button type="button" aria-pressed={tab === "resolved"} onClick={() => setTab("resolved")}>
              Resolved · {resolvedCount}
            </button>
            <button type="button" aria-pressed={tab === "all"} onClick={() => setTab("all")}>
              All
            </button>
          </div>
          {draft ? (
            <DraftCard
              draft={draft}
              onCancel={() => setDraft(null)}
              onSubmit={async (body) => {
                try {
                  const { thread } = await post<{ thread: Thread }>(`${path}/comments`, {
                    anchorSeq: artifact.headSeq,
                    startOffsetUtf16: draft.selection.start,
                    endOffsetUtf16: draft.selection.end,
                    quoteExact: draft.selection.quote,
                    bodyMarkdown: draft.askAgent ? `@agent ${body}` : body,
                  });
                  setDraft(null);
                  window.getSelection()?.removeAllRanges();
                  await load();
                  setActiveThread(thread.id);
                } catch (err) {
                  if (err instanceof ApiError && err.code === "stale_anchor") {
                    await load();
                    throw new Error("The document changed underneath you — select the text again.");
                  }
                  throw err;
                }
              }}
            />
          ) : null}
          {threads.map((thread) => (
            <ThreadCard
              key={thread.id}
              thread={thread}
              active={thread.id === activeThread}
              canComment={!!canComment}
              me={me}
              onFocus={() => setActiveThread(thread.id)}
              onAction={async (action, body) => {
                await patch(`${path}/comments/${thread.id}`, { action, bodyMarkdown: body || undefined });
                await load();
              }}
            />
          ))}
          {threads.length === 0 && !draft ? (
            <p className="muted small empty">
              {tab === "open"
                ? "No open comments. Select text in the document to start a thread."
                : "Nothing here yet."}
            </p>
          ) : null}
        </aside>
      </div>

      {toast ? (
        <div className="toast" role="status">
          <span className="mono">
            seq {toast.from} → {toast.to}
          </span>
          <span>{toast.text}</span>
          <Link href={`/w/${ws}/a/${id}/history`}>View diff</Link>
        </div>
      ) : null}
    </div>
  );
}

/** Mobile comment sheet header: "Comment 1 of N" with previous/next arrows (UI 07). */
function SheetNav({
  threads,
  activeId,
  onSelect,
  onClose,
}: {
  threads: Thread[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const index = Math.max(
    0,
    threads.findIndex((t) => t.id === activeId),
  );
  const go = (delta: number) => {
    const next = threads[(index + delta + threads.length) % threads.length];
    if (next) onSelect(next.id);
  };
  return (
    <div className="sheet-nav">
      <strong>{threads.length ? `Comment ${index + 1} of ${threads.length}` : "No open comments"}</strong>
      <span className="row">
        <button
          type="button"
          className="button"
          aria-label="Previous comment"
          disabled={threads.length < 2}
          onClick={() => go(-1)}
        >
          <ChevronUp size={18} />
        </button>
        <button
          type="button"
          className="button"
          aria-label="Next comment"
          disabled={threads.length < 2}
          onClick={() => go(1)}
        >
          <ChevronDown size={18} />
        </button>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close comments">
          <X size={18} />
        </button>
      </span>
    </div>
  );
}

function HandOff({ ws, artifact, count }: { ws: string; artifact: string; count: number }) {
  const prompt = `Address all open comments on artifact "${artifact}" in ${ws}`;
  const [copied, setCopied] = useState(false);
  return (
    <section className="card handoff">
      <h2>
        <Sparkles size={18} /> Hand off to an agent
      </h2>
      <p className="muted small">
        {count} open comment{count === 1 ? "" : "s"}. Paste this into Claude Code or Cursor — the agent reads them
        inline and resolves them in one patch.
      </p>
      <pre className="prompt">{prompt}</pre>
      <button
        type="button"
        className="button primary block"
        onClick={() => {
          void navigator.clipboard?.writeText(prompt);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Copied" : "Copy agent prompt"}
      </button>
    </section>
  );
}

function DraftCard({
  draft,
  onCancel,
  onSubmit,
}: {
  draft: { selection: SourceSelection; askAgent: boolean };
  onCancel: () => void;
  onSubmit: (body: string) => Promise<void>;
}) {
  const [body, setBody] = useState(draft.askAgent ? "" : "");
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="card thread active">
      <blockquote className="quote">“{draft.selection.quote.slice(0, 160)}”</blockquote>
      <label className="small muted">
        {draft.askAgent ? "Ask the agent" : "Comment"}
        <textarea
          // biome-ignore lint/a11y/noAutofocus: the composer opens from an explicit click
          autoFocus
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={draft.askAgent ? "What should the agent change here?" : "Leave a comment…"}
        />
      </label>
      {error ? <p className="error small">{error}</p> : null}
      <div className="row end">
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="button dark"
          disabled={!body.trim()}
          onClick={() =>
            onSubmit(body.trim()).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
          }
        >
          Comment
        </button>
      </div>
    </section>
  );
}

function ThreadCard({
  thread,
  active,
  canComment,
  me,
  onFocus,
  onAction,
}: {
  thread: Thread;
  active: boolean;
  canComment: boolean;
  me: Me;
  onFocus: () => void;
  onAction: (action: "reply" | "resolve" | "reopen", body: string) => Promise<void>;
}) {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (action: "reply" | "resolve" | "reopen") => {
    setBusy(true);
    try {
      await onAction(action, reply.trim());
      setReply("");
    } finally {
      setBusy(false);
    }
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: focus follows the reply box
    <section
      id={`thread-${thread.id}`}
      className={`card thread ${active ? "active" : ""} ${thread.status}`}
      onClick={onFocus}
    >
      <div className="row between">
        <span className="mono small muted">§ {thread.sectionHeading?.replace(/^#+\s*/, "") ?? "Document"}</span>
        {thread.status !== "open" ? (
          <Badge tone={thread.status === "orphaned" ? "red" : "green"}>
            {thread.status === "resolved" ? `Resolved in seq ${thread.resolvedInSeq}` : "Orphaned"}
          </Badge>
        ) : null}
      </div>
      <blockquote className="quote">“{thread.quoteExact.slice(0, 160)}”</blockquote>
      {thread.messages.map((m) => (
        <div key={m.id} className="message">
          <Avatar name={m.authorName} agent={m.authorType === "agent"} />
          <div>
            <div className="small">
              <strong>{m.authorId === me.user.id ? "You" : m.authorName}</strong>{" "}
              <span className="muted">· {timeAgo(m.createdAt)}</span>
            </div>
            <div className="message-body">{m.bodyMarkdown}</div>
          </div>
        </div>
      ))}
      {canComment && active ? (
        <>
          <label className="small muted">
            Reply
            <textarea
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              placeholder="Reply, or @agent to delegate…"
            />
          </label>
          <div className="row end">
            {thread.status === "open" ? (
              <button type="button" className="button" disabled={busy} onClick={() => void run("resolve")}>
                Resolve
              </button>
            ) : (
              <button type="button" className="button" disabled={busy} onClick={() => void run("reopen")}>
                Reopen
              </button>
            )}
            <button
              type="button"
              className="button dark"
              disabled={busy || !reply.trim()}
              onClick={() => void run("reply")}
            >
              Reply
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
