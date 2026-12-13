import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  History as HistoryIcon,
  Link2,
  List,
  MessageSquare,
  Pencil,
  Pin,
  Send,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  type ArtifactResponse,
  api,
  artifactPath,
  type Me,
  patch,
  post,
  type Revision,
  type Thread,
  type Workspace,
} from "../api";
import { type LiveEvent, useLiveEvents } from "../reader/live";
import { MarkdownView } from "../reader/MarkdownView";
import { outline } from "../reader/pipeline";
import { type SourceSelection, selectionToSource } from "../reader/selection";
import { Link, navigate, usePath } from "../router";
import { AppRail, useShellInfo } from "../shell";
import { Avatar, btnDark, btnOutline, btnPrimary, copyText, timeAgo } from "../ui";

const SharePopover = lazy(() => import("./SharePopover").then((m) => ({ default: m.SharePopover })));

type PaneTab = "conversation" | "open";
type Toast = { headSeq: number; fromSeq: number; resolved: number; added: number; deleted: number };

const TOC_KEY = "scholia.toc.pinned";

const iconButton =
  "inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border-0 bg-transparent text-ink-2 hover:bg-paper-2";
const threadCard = "flex cursor-pointer flex-col gap-3 rounded-2xl border border-line bg-surface p-3.5";
const threadCardActive = "border-orange-line shadow-[0_0_0_3px_var(--color-orange-soft)]";
const quoteBlock =
  "block w-full rounded-lg bg-[var(--color-quote-bg)] px-2.5 py-[7px] text-left text-[13px] leading-normal text-[var(--color-quote-ink)] shadow-[inset_2px_0_0_var(--color-orange-line)]";
const messageRow = "flex items-start gap-2.5";
const messageMeta = "text-[13px] [&>span]:text-muted";
const messageText = "text-sm leading-[1.55] text-ink-3 [overflow-wrap:anywhere]";

/** Board 02: document reader with outline, margin comment bubbles and the unified Conversation pane. */
export function Reader({ ws, id, me }: { ws: string; id: string; me: Me }) {
  const path = artifactPath(ws, id);
  const info = useShellInfo(ws);
  const [data, setData] = useState<ArtifactResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [tab, setTab] = useState<PaneTab>("conversation");
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [selection, setSelection] = useState<SourceSelection | null>(null);
  const [draft, setDraft] = useState<{ selection: SourceSelection; askAgent: boolean } | null>(null);
  const [presence, setPresence] = useState<{ viewers: number; people: string[] }>({ viewers: 0, people: [] });
  const [toast, setToast] = useState<Toast | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [pinned, setPinned] = useState(() => (localStorage.getItem(TOC_KEY) ?? "1") === "1");
  const [currentHeading, setCurrentHeading] = useState(0);
  const [bubbles, setBubbles] = useState<{ threadId: string; count: number; top: number }[]>([]);
  const [narrowToc, setNarrowToc] = useState(() => window.matchMedia("(max-width: 1279px)").matches);
  const [narrowSheet, setNarrowSheet] = useState(() => window.matchMedia("(max-width: 1023px)").matches);
  const docRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const loadTicket = useRef(0);
  const pathRef = useRef(path);
  pathRef.current = path;
  const seenRef = useRef(0);
  const scrolledThread = useRef<string | null>(null);
  const shareRef = useRef<HTMLButtonElement>(null);
  const pathName = usePath();
  const [hash, setHash] = useState(() => window.location.hash);
  const query = useMemo(() => new URLSearchParams(pathName.split("?")[1] ?? window.location.search), [pathName]);

  useEffect(() => {
    const toc = window.matchMedia("(max-width: 1279px)");
    const sheet = window.matchMedia("(max-width: 1023px)");
    const onToc = () => setNarrowToc(toc.matches);
    const onSheet = () => setNarrowSheet(sheet.matches);
    toc.addEventListener("change", onToc);
    sheet.addEventListener("change", onSheet);
    return () => {
      toc.removeEventListener("change", onToc);
      sheet.removeEventListener("change", onSheet);
    };
  }, []);

  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // The selection toolbar must never outlive the selection it points at.
  useEffect(() => {
    const onSelectionChange = () => {
      const sel = window.getSelection();
      const text = sel?.toString().trim() ?? "";
      if (text && !sel?.isCollapsed) return;
      if (toolbarRef.current?.contains(document.activeElement)) return;
      setSelection((current) => (current ? null : current));
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  // On a phone the comment sheet covers the reader, so it takes focus and gives it back.
  useEffect(() => {
    if (!sheetOpen || !narrowSheet) return;
    const previous = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus();
    return () => previous?.focus?.();
  }, [sheetOpen, narrowSheet]);

  // Reset per-document UI state when the same Reader instance is reused for another document.
  // biome-ignore lint/correctness/useExhaustiveDependencies: id is the reset trigger; setters and refs are stable
  useEffect(() => {
    seenRef.current = 0;
    scrolledThread.current = null;
    loadTicket.current += 1;
    pathRef.current = path;
    setData(null);
    setActiveThread(null);
    setBubbles([]);
    setTab("conversation");
    setSelection(null);
    setDraft(null);
    setSheetOpen(false);
  }, [id, path]);

  const load = useCallback(() => {
    const ticket = ++loadTicket.current;
    return api<ArtifactResponse>(path)
      .then((res) => {
        if (ticket !== loadTicket.current || pathRef.current !== path) return null;
        setData(res);
        setError(null);
        return res;
      })
      .catch((err: unknown) => {
        if (ticket !== loadTicket.current || pathRef.current !== path) return null;
        setError(err instanceof ApiError ? err.code : String(err));
        return null;
      });
  }, [path]);

  useEffect(() => {
    void load();
    api<{ workspace: Workspace }>(`/v1/workspaces/${ws}`).then((r) => setWorkspace(r.workspace));
    api<{ revisions: Revision[] }>(`${path}/revisions`)
      .then((r) => {
        if (pathRef.current === path) setRevisions(r.revisions.slice(0, 4));
      })
      .catch(() => {
        if (pathRef.current === path) setRevisions([]);
      });
  }, [load, path, ws]);

  // Read cursor for Board 01 "Unread": viewing a document marks its head as seen.
  useEffect(() => {
    const head = data?.artifact.headSeq;
    if (!head || seenRef.current >= head) return;
    void post(`${path}/seen`, { seq: head })
      .then(() => {
        seenRef.current = head;
      })
      .catch(() => undefined);
  }, [data?.artifact.headSeq, path]);

  const onEvent = useCallback(
    (event: LiveEvent) => {
      const p = event.payload;
      if (event.type === "presence") {
        setPresence({ viewers: Number(p.viewers ?? 0), people: (p.people as string[]) ?? [] });
      } else if (event.type === "artifact_updated") {
        const fromSeq = data?.artifact.headSeq ?? Number(p.fromSeq ?? 0);
        void load().then(() => {
          setToast({
            headSeq: Number(p.headSeq),
            fromSeq,
            resolved: (p.resolvedThreadIds as string[] | undefined)?.length ?? 0,
            added: Number(p.added ?? 0),
            deleted: Number(p.deleted ?? 0),
          });
          api<{ revisions: Revision[] }>(`${path}/revisions`)
            .then((r) => setRevisions(r.revisions.slice(0, 4)))
            .catch(() => undefined);
        });
      } else {
        void load();
      }
    },
    [data?.artifact.headSeq, load, path],
  );
  const { connected } = useLiveEvents(data ? `${path}/ws` : null, onEvent);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 9000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    localStorage.setItem(TOC_KEY, pinned ? "1" : "0");
  }, [pinned]);

  const source = data?.contentMarkdown ?? "";
  const comments = data?.comments ?? [];
  const openThreads = useMemo(() => comments.filter((t) => t.status === "open"), [comments]);
  const rangeThreads = useMemo(
    () => openThreads.filter((t) => t.startOffsetUtf16 !== null && t.endOffsetUtf16 !== null),
    [openThreads],
  );
  const resolvedCount = data?.artifact.resolvedCommentCount ?? comments.filter((t) => t.status === "resolved").length;
  const headings = useMemo(() => outline(source).filter((h) => h.depth <= 2), [source]);
  const canComment = !!workspace && workspace.role !== "viewer";
  const canEdit = !!workspace && (workspace.role === "owner" || workspace.role === "editor");

  const deepLink = useMemo(
    () => parseDeepLink(hash, pathName.split("?")[1] ?? window.location.search),
    [hash, pathName],
  );
  const deepLinkMatches = !!deepLink && (!deepLink.seq || deepLink.seq === data?.artifact.headSeq);
  const highlights = useMemo(
    () => [
      ...rangeThreads.map((t) => ({ id: t.id, start: t.startOffsetUtf16 ?? 0, end: t.endOffsetUtf16 ?? 0 })),
      ...(deepLinkMatches && deepLink ? [{ id: "__deep-link__", start: deepLink.start, end: deepLink.end }] : []),
    ],
    [rangeThreads, deepLink, deepLinkMatches],
  );

  // `?thread=` (search results, Needs you) focuses one thread on open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read ?thread for the new artifact too
  useEffect(() => {
    const thread = query.get("thread");
    if (!thread) return;
    setActiveThread(thread);
    setSheetOpen(true);
  }, [query, id]);

  // Select the pane that actually contains the focused thread once comments load, and scroll it into view once.
  useEffect(() => {
    if (!activeThread || !data) return;
    const thread = data.comments.find((item) => item.id === activeThread);
    if (!thread) return;
    if (thread.status !== "open") setTab("conversation");
    if (scrolledThread.current === activeThread) return;
    scrolledThread.current = activeThread;
    setTimeout(() => {
      document.getElementById(`thread-${activeThread}`)?.scrollIntoView({ block: "nearest" });
    }, 80);
  }, [activeThread, data]);

  // Deep link (`#seq=42&at=12-34`) highlights and scrolls to the passage, including later hash changes.
  useEffect(() => {
    if (!deepLink || !deepLinkMatches || !data) return;
    const timer = setTimeout(() => {
      for (const old of docRef.current?.querySelectorAll("mark.deep-link") ?? []) old.classList.remove("deep-link");
      const mark = docRef.current?.querySelector<HTMLElement>('mark[data-thread-id="__deep-link__"]');
      if (!mark) return;
      mark.classList.add("deep-link");
      mark.scrollIntoView({ block: "center" });
    }, 120);
    return () => clearTimeout(timer);
  }, [deepLink, deepLinkMatches, data]);

  // Comment count bubbles in the right margin, one per rendered block.
  useLayoutEffect(() => {
    if (!data) return;
    const build = () => {
      const article = docRef.current;
      const body = article?.querySelector(".markdown-body");
      if (!article || !body) return;
      const articleTop = article.getBoundingClientRect().top;
      const groups = new Map<HTMLElement, string[]>();
      for (const thread of rangeThreads) {
        const mark = body.querySelector<HTMLElement>(`mark[data-thread-id~="${thread.id}"]`);
        const block = mark?.closest<HTMLElement>(
          "p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, .callout, .table-wrap, figure",
        );
        if (!block) continue;
        const list = groups.get(block) ?? [];
        list.push(thread.id);
        groups.set(block, list);
      }
      setBubbles(
        [...groups.entries()].map(([block, ids]) => ({
          threadId: ids[0] ?? "",
          count: ids.length,
          top: block.getBoundingClientRect().top - articleTop,
        })),
      );
    };
    build();
    const observer = new ResizeObserver(build);
    if (docRef.current) observer.observe(docRef.current);
    window.addEventListener("resize", build);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", build);
    };
  }, [data, rangeThreads]);

  // Outline "current section" follows the scroll position.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || headings.length === 0) return;
    const onScroll = () => {
      const top = scroller.getBoundingClientRect().top + 120;
      let index = 0;
      headings.forEach((heading, i) => {
        const el = docRef.current?.querySelector<HTMLElement>(`[data-utf16-start="${heading.offset}"]`);
        if (el && el.getBoundingClientRect().top <= top) index = i;
      });
      setCurrentHeading(index);
    };
    onScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [headings]);

  // `C` opens the composer for the current selection (Board 02).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key === "Escape" && (sheetOpen || tocOpen)) {
        setSheetOpen(false);
        setTocOpen(false);
        return;
      }
      if (event.key.toLowerCase() !== "c" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (!selection || !canComment) return;
      event.preventDefault();
      setActiveThread(null);
      setDraft({ selection, askAgent: false });
      setSelection(null);
      setSheetOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, canComment, sheetOpen, tocOpen]);

  if (error)
    return <div className="grid min-h-[60vh] place-items-center p-6 text-red">Could not open document: {error}</div>;
  if (!data) return <div className="grid min-h-[60vh] place-items-center p-6 text-muted">Loading…</div>;

  const { artifact } = data;
  const hasTitleHeading = /^\s*# /.test(source);
  const openIndex = Math.max(
    0,
    openThreads.findIndex((t) => t.id === activeThread),
  );
  const outlinePinned = pinned && !narrowToc;
  const mobileSheet = sheetOpen && narrowSheet;
  const mobileCommentOnly = mobileSheet && !!activeThread;
  const mobileDraft = mobileSheet && !!draft;
  const draftCard = draft ? (
    <DraftCard
      draft={draft}
      onCancel={() => setDraft(null)}
      onSubmit={async (body, mentions) => {
        try {
          const { thread } = await post<{ thread: Thread }>(`${path}/comments`, {
            anchorSeq: draft.selection.seq ?? artifact.headSeq,
            startOffsetUtf16: draft.selection.start,
            endOffsetUtf16: draft.selection.end,
            quoteExact: draft.selection.quote,
            bodyMarkdown: body,
            ...(mentions.length ? { mentions } : {}),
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
  ) : null;

  async function startEdit() {
    await post(`${path}/edit-mode`, { mode: "live_yjs" });
    navigate(`/w/${ws}/a/${id}/edit`);
  }

  async function toggleFavorite() {
    const method = artifact.isFavorite ? "DELETE" : "PUT";
    await api(`${path}/favorite`, { method });
    await load();
  }

  function focusThread(threadId: string, revealPassage = false) {
    const target = comments.find((thread) => thread.id === threadId);
    setActiveThread(threadId);
    setTab(target && target.status !== "open" ? "conversation" : "open");
    setSheetOpen(true);
    setTimeout(() => {
      if (revealPassage) {
        docRef.current
          ?.querySelector(`mark[data-thread-id~="${threadId}"]`)
          ?.scrollIntoView({ block: "center", behavior: "smooth" });
      }
      document.getElementById(`thread-${threadId}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 60);
  }

  function openSheet() {
    const first = activeThread ?? openThreads[0]?.id;
    if (first) focusThread(first, true);
    else setSheetOpen(true);
  }

  function copyPassage(sel: SourceSelection) {
    const url = `${window.location.origin}/w/${ws}/a/${artifact.slug}#seq=${artifact.headSeq}&at=${sel.start}-${sel.end}`;
    setSelection(null);
    void copyText(url)
      .then(() => setNotice("Link to this passage copied"))
      .catch(() => setNotice("Could not copy the link"));
  }

  return (
    <div className="flex min-h-screen bg-paper">
      <AppRail ws={ws} me={me} active="documents" info={info} />
      <div className="flex min-w-0 flex-1">
        <div className="flex h-screen min-w-0 flex-1 flex-col overflow-hidden max-lg:h-auto max-lg:min-h-screen max-lg:overflow-visible max-lg:pb-[60px]">
          <header
            className="z-10 flex min-h-[60px] flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line bg-surface px-5 py-2 max-lg:sticky max-lg:top-0 max-lg:min-h-14 max-lg:px-3 max-lg:py-1.5"
            inert={mobileSheet || undefined}
          >
            <nav
              className="flex min-w-0 flex-1 basis-80 items-center gap-1.5 text-[13px] text-muted max-lg:basis-[200px] max-lg:text-[12.5px]"
              aria-label="Breadcrumb"
            >
              <Link
                href={`/w/${ws}`}
                className="flex h-9 w-9 flex-none items-center justify-center rounded-lg text-ink hover:bg-paper lg:hidden"
                aria-label="Back to documents"
              >
                <ChevronLeft size={18} />
              </Link>
              <Link href={`/w/${ws}`} className="text-muted hover:text-ink max-lg:hidden">
                {workspace?.name ?? ws}
              </Link>
              {artifact.folder ? (
                <>
                  <span className="max-lg:hidden" aria-hidden="true">
                    /
                  </span>
                  <Link
                    href={`/w/${ws}?folder=${encodeURIComponent(artifact.folder.id)}`}
                    className="text-muted hover:text-ink max-lg:hidden"
                  >
                    {artifact.folder.name}
                  </Link>
                </>
              ) : null}
              <span className="max-lg:hidden" aria-hidden="true">
                /
              </span>
              <span className="flex min-w-0 flex-1 flex-col lg:flex-row lg:items-center lg:gap-1.5">
                <span className="truncate text-[14px] font-bold text-ink lg:text-[13px] lg:font-semibold">
                  {artifact.title}
                </span>
                <span className="truncate font-mono text-[11px] text-muted lg:hidden">
                  v{artifact.headSeq} · updated {timeAgo(artifact.updatedAt)}
                </span>
              </span>
              <button
                type="button"
                className={`flex h-8 w-8 flex-none items-center justify-center rounded-lg border-0 bg-transparent hover:bg-paper ${artifact.isFavorite ? "text-orange" : "text-muted"}`}
                aria-label={artifact.isFavorite ? "Remove from favourites" : "Add to favourites"}
                aria-pressed={!!artifact.isFavorite}
                onClick={() => void toggleFavorite()}
              >
                <Star size={16} fill={artifact.isFavorite ? "currentColor" : "none"} />
              </button>
            </nav>
            <div className="flex flex-wrap items-center gap-2.5 max-lg:gap-1.5">
              <span
                className={`flex items-center gap-1.5 text-xs font-medium max-lg:hidden ${connected ? "text-green" : "text-muted"}`}
              >
                <span className="h-[7px] w-[7px] animate-pulse-dot rounded-full bg-current" />
                {connected ? "Live" : "Offline"}
              </span>
              <div
                className="flex items-center max-lg:hidden [&>*+*]:-ml-1.5 [&>span]:shadow-[0_0_0_2px_var(--color-surface)]"
                title={`Here now: ${presence.people.join(", ") || me.user.displayName}`}
              >
                {presence.people.slice(0, 2).map((name) => (
                  <Avatar key={name} name={name} size={30} />
                ))}
                <span
                  className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full bg-indigo text-on-accent"
                  title="Agents watching this document"
                >
                  <Sparkles size={13} aria-hidden="true" />
                </span>
              </div>
              <span className="h-6 w-px bg-line max-lg:hidden" aria-hidden="true" />
              <Link
                href={`/w/${ws}/a/${id}/history`}
                className="flex h-10 w-10 items-center justify-center rounded-[9px] text-ink-2 hover:bg-paper max-lg:hidden"
                aria-label="History"
              >
                <HistoryIcon size={18} />
              </Link>
              {canEdit ? (
                <button
                  type="button"
                  className="inline-flex h-10 items-center gap-[7px] rounded-[9px] border border-field-strong bg-surface px-3.5 text-[13.5px] font-semibold text-ink hover:bg-paper max-lg:hidden"
                  onClick={() => void startEdit()}
                >
                  <Pencil size={15} /> Edit
                </button>
              ) : null}
              <span className="relative inline-flex">
                <button
                  ref={shareRef}
                  type="button"
                  className="inline-flex h-10 items-center gap-[7px] rounded-[9px] border-0 bg-ink px-4 text-[13.5px] font-semibold text-surface hover:opacity-90 max-lg:hidden"
                  onClick={() => setSharing((s) => !s)}
                >
                  Share
                </button>
                {sharing ? (
                  <Suspense fallback={null}>
                    <SharePopover
                      ws={ws}
                      data={data}
                      canEdit={canEdit}
                      canReview={canComment}
                      onClose={() => {
                        setSharing(false);
                        shareRef.current?.focus();
                      }}
                      onChanged={() => void load()}
                    />
                  </Suspense>
                ) : null}
              </span>
              {headings.length ? (
                <button
                  type="button"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[9px] border border-field-strong bg-surface text-ink hover:bg-paper lg:hidden"
                  onClick={() => {
                    setSheetOpen(false);
                    setTocOpen((open) => !open);
                  }}
                  aria-expanded={tocOpen}
                  aria-label="On this page"
                >
                  <List size={17} />
                </button>
              ) : null}
              <button
                type="button"
                className="inline-flex h-10 items-center gap-[7px] rounded-[9px] border border-field-strong bg-surface px-3.5 text-[13.5px] font-semibold text-ink hover:bg-paper lg:hidden"
                onClick={() => {
                  setTocOpen(false);
                  openSheet();
                }}
                aria-label={`${openThreads.length} open comments`}
              >
                <MessageSquare size={16} /> {openThreads.length}
              </button>
            </div>
          </header>

          <div className="flex min-h-0 flex-1 max-lg:block">
            <div
              className="min-w-0 flex-[999_1_640px] overflow-y-auto bg-surface max-lg:overflow-visible"
              ref={scrollRef}
              inert={mobileSheet || undefined}
            >
              <div className="flex min-h-full items-start justify-center gap-x-2 max-lg:block">
                {headings.length ? (
                  <nav
                    className={`sticky top-0 z-[5] flex-none self-start pt-12 max-md:hidden ${outlinePinned ? "w-[216px] pl-4" : "group w-11 pl-[18px]"}`}
                    aria-label="On this page"
                  >
                    {outlinePinned ? (
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-2 px-1 pb-1.5 pl-2.5">
                          <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">
                            On this page
                          </span>
                          <button
                            type="button"
                            className="flex h-[30px] w-[30px] items-center justify-center rounded-[7px] border-0 bg-paper-2 text-ink"
                            aria-pressed
                            aria-label="Unpin outline (show on hover)"
                            title="Unpin outline (show on hover)"
                            onClick={() => setPinned(false)}
                          >
                            <Pin size={15} />
                          </button>
                        </div>
                        {headings.map((heading, i) => {
                          const count = countIn(heading.offset, headings[i + 1]?.offset, rangeThreads);
                          return (
                            <TocLink
                              key={heading.offset}
                              heading={heading}
                              current={i === currentHeading}
                              count={count}
                              docRef={docRef}
                            />
                          );
                        })}
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-col gap-[9px] py-2" aria-hidden="true">
                          {headings.map((heading, i) => {
                            const count = countIn(heading.offset, headings[i + 1]?.offset, rangeThreads);
                            return (
                              <span key={heading.offset} className="flex items-center gap-1">
                                <span
                                  className={`block h-[3px] rounded-sm ${i === currentHeading ? "w-5 bg-ink" : count ? "w-3 bg-indigo" : "w-3 bg-field-strong"}`}
                                />
                                <span
                                  className={`h-[5px] w-[5px] rounded-full ${count ? "bg-orange" : "bg-transparent"}`}
                                />
                              </span>
                            );
                          })}
                        </div>
                        <div className="pointer-events-none absolute left-1.5 top-12 z-20 flex w-60 -translate-x-2 flex-col gap-0.5 rounded-2xl border border-line bg-surface px-2 py-2.5 opacity-0 shadow-lg transition group-focus-within:pointer-events-auto group-focus-within:translate-x-0 group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:translate-x-0 group-hover:opacity-100">
                          <div className="flex items-center justify-between gap-2 px-1 pb-1.5 pl-2.5">
                            <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">
                              On this page
                            </span>
                            <button
                              type="button"
                              className="flex h-[30px] w-[30px] items-center justify-center rounded-[7px] border-0 bg-transparent text-muted hover:bg-paper-2 hover:text-ink"
                              aria-label="Pin outline open"
                              title="Pin outline open"
                              onClick={() => setPinned(true)}
                            >
                              <Pin size={15} />
                            </button>
                          </div>
                          {headings.map((heading, i) => {
                            const count = countIn(heading.offset, headings[i + 1]?.offset, rangeThreads);
                            return (
                              <TocLink
                                key={heading.offset}
                                heading={heading}
                                current={i === currentHeading}
                                count={count}
                                docRef={docRef}
                              />
                            );
                          })}
                        </div>
                      </>
                    )}
                  </nav>
                ) : null}

                <article
                  className="relative min-w-0 max-w-[864px] flex-[1_1_560px] px-20 pb-24 pl-6 pt-12 text-[17px] leading-[1.72] text-ink-3 max-lg:max-w-none max-lg:px-5 max-lg:pb-16 max-lg:pt-7 max-lg:text-base max-lg:leading-[1.7]"
                  ref={docRef}
                >
                  <div className="mb-4.5 flex flex-wrap gap-2 text-[12.5px] leading-none max-lg:mb-3.5">
                    <span className="rounded-[7px] bg-paper-2 px-[9px] py-1.5 font-medium text-ink-2">
                      {artifact.folder?.name ?? "Document"}
                    </span>
                    <span className="rounded-[7px] bg-paper-2 px-[9px] py-1.5 font-mono text-ink-2">
                      v{artifact.headSeq}
                    </span>
                    {artifact.isPublic ? (
                      <span className="rounded-[7px] bg-paper-2 px-[9px] py-1.5 font-medium text-ink-2">Public</span>
                    ) : null}
                  </div>
                  <h1 className="mb-4.5 font-display text-[clamp(28px,2.9vw,44px)] font-extrabold leading-[1.08] tracking-[-0.035em] text-ink [text-wrap:balance] max-lg:text-[28px]">
                    {artifact.title}
                  </h1>
                  <div className="mb-8 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line-soft pb-7 text-[13.5px] text-muted max-lg:mb-6 max-lg:gap-x-3 max-lg:gap-y-1.5 max-lg:pb-[18px]">
                    <span className="flex items-center gap-2">
                      <Avatar
                        name={artifact.createdByName ?? artifact.updatedByName ?? "Someone"}
                        agent={(artifact.createdByType ?? artifact.updatedByType) === "agent"}
                        size={22}
                      />
                      Written by{" "}
                      <strong className="font-semibold text-ink">
                        {artifact.createdByName ?? artifact.updatedByName ?? "Someone"}
                      </strong>
                    </span>
                    <span>Updated {timeAgo(artifact.updatedAt)}</span>
                    <span className="ml-auto flex gap-1.5 max-sm:ml-0 max-sm:w-full">
                      <span className="inline-flex whitespace-nowrap rounded-full bg-orange-soft px-[9px] py-[3px] text-[12.5px] font-bold text-orange-ink">
                        {openThreads.length} open
                      </span>
                      <span className="inline-flex whitespace-nowrap rounded-full bg-green-tint px-[9px] py-[3px] text-[12.5px] font-bold text-green-ink">
                        {resolvedCount} resolved
                      </span>
                    </span>
                  </div>
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer selection creates comments; threads are keyboard reachable in the pane */}
                  <div
                    className={hasTitleHeading ? "[&>.markdown-body>h1:first-of-type]:hidden" : ""}
                    onMouseUp={() => {
                      if (!canComment || !docRef.current) return;
                      const selected = selectionToSource(window.getSelection(), docRef.current, source);
                      setSelection(selected ? { ...selected, seq: artifact.headSeq } : null);
                    }}
                  >
                    <MarkdownView
                      source={source}
                      highlights={highlights}
                      activeThreadId={activeThread}
                      onAnchorClick={(threadId) => focusThread(threadId)}
                    />
                  </div>
                  {bubbles.map((bubble) => (
                    <button
                      key={bubble.threadId}
                      type="button"
                      className={`absolute right-6 z-[2] flex h-[30px] min-w-11 items-center justify-center gap-[5px] rounded-full border px-[9px] text-[12.5px] font-semibold max-lg:static max-lg:mt-1.5 max-lg:w-max ${
                        activeThread === bubble.threadId
                          ? "border-orange bg-orange text-on-orange shadow-sm"
                          : "border-orange-line bg-surface text-orange-ink hover:bg-orange-soft"
                      }`}
                      style={{ top: bubble.top } as CSSProperties}
                      aria-label={`${bubble.count} message${bubble.count === 1 ? "" : "s"} on this block`}
                      onClick={() => focusThread(bubble.threadId)}
                    >
                      <MessageSquare size={14} /> {bubble.count}
                    </button>
                  ))}
                </article>
              </div>
            </div>

            {tocOpen && headings.length ? (
              <>
                <button
                  type="button"
                  className="fixed inset-0 bottom-[60px] z-[44] border-0 bg-[#16181D]/35 lg:hidden"
                  aria-label="Close outline"
                  onClick={() => setTocOpen(false)}
                />
                <nav
                  className="fixed inset-x-0 bottom-[60px] z-[45] flex max-h-[65vh] animate-sheet flex-col overflow-y-auto rounded-t-[18px] border-t border-line bg-surface px-4 pb-5 pt-2 shadow-[0_-8px_28px_rgba(22,24,29,0.18)] lg:hidden"
                  aria-label="On this page"
                >
                  <span className="mx-auto mb-2 h-1 w-10 rounded-full bg-field-strong" aria-hidden="true" />
                  <div className="mb-2 flex items-center justify-between border-b border-line-soft pb-2">
                    <span className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">
                      On this page
                    </span>
                    <button
                      type="button"
                      className={iconButton}
                      aria-label="Close outline"
                      onClick={() => setTocOpen(false)}
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {headings.map((heading, i) => (
                      <TocLink
                        key={heading.offset}
                        heading={heading}
                        current={currentHeading === i}
                        count={countIn(heading.offset, headings[i + 1]?.offset, rangeThreads)}
                        docRef={docRef}
                        onSelect={() => setTocOpen(false)}
                      />
                    ))}
                  </div>
                </nav>
              </>
            ) : null}

            {sheetOpen ? (
              <button
                type="button"
                className="fixed inset-0 bottom-[60px] z-[44] border-0 bg-[#16181D]/35 lg:hidden"
                aria-label="Close comments"
                onClick={() => setSheetOpen(false)}
              />
            ) : null}

            <aside
              ref={sheetRef}
              tabIndex={-1}
              {...(mobileSheet ? { role: "dialog" as const, "aria-modal": true as const } : {})}
              className={`${sheetOpen ? "flex" : "hidden"} h-full min-h-0 min-w-[320px] max-w-[420px] flex-[1_1_360px] flex-col border-l border-line bg-pane outline-none lg:flex max-lg:fixed max-lg:inset-x-0 max-lg:bottom-[60px] max-lg:z-[45] max-lg:h-auto max-lg:max-h-[72vh] max-lg:min-w-0 max-lg:max-w-none max-lg:animate-sheet max-lg:rounded-t-[18px] max-lg:border-l-0 max-lg:border-t max-lg:bg-surface max-lg:shadow-[0_-8px_28px_rgba(22,24,29,0.18)]`}
              aria-label="Conversation"
            >
              <span className="mx-auto mt-2 h-1 w-10 rounded-full bg-field-strong lg:hidden" aria-hidden="true" />
              <div className="flex items-center justify-between gap-2 border-b border-line-soft px-4 py-2 lg:hidden">
                <strong className="text-[15px]">
                  {draft
                    ? "New comment"
                    : openThreads.length
                      ? `Comment ${openIndex + 1} of ${openThreads.length}`
                      : "No open comments"}
                </strong>
                <span className="flex items-center gap-1">
                  <button
                    type="button"
                    className={iconButton}
                    aria-label="Previous comment"
                    disabled={openThreads.length < 2}
                    onClick={() => {
                      const next = openThreads[(openIndex - 1 + openThreads.length) % openThreads.length];
                      if (next) focusThread(next.id);
                    }}
                  >
                    <ChevronUp size={18} />
                  </button>
                  <button
                    type="button"
                    className={iconButton}
                    aria-label="Next comment"
                    disabled={openThreads.length < 2}
                    onClick={() => {
                      const next = openThreads[(openIndex + 1) % openThreads.length];
                      if (next) focusThread(next.id);
                    }}
                  >
                    <ChevronDown size={18} />
                  </button>
                  <button type="button" className={iconButton} onClick={() => setSheetOpen(false)} aria-label="Close">
                    <X size={18} />
                  </button>
                </span>
              </div>
              <div
                className={`flex flex-none gap-[18px] border-b border-line bg-surface px-5 ${mobileCommentOnly ? "max-lg:hidden" : ""}`}
                role="tablist"
                aria-label="Pane"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "conversation"}
                  className="mb-[-1px] flex h-[52px] items-center gap-1.5 border-0 border-b-2 border-transparent bg-transparent p-0 text-[13.5px] font-semibold text-muted aria-selected:border-b-ink aria-selected:text-ink"
                  onClick={() => setTab("conversation")}
                >
                  Conversation
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "open"}
                  className="mb-[-1px] flex h-[52px] items-center gap-1.5 border-0 border-b-2 border-transparent bg-transparent p-0 text-[13.5px] font-semibold text-muted aria-selected:border-b-ink aria-selected:text-ink"
                  onClick={() => setTab("open")}
                >
                  Open comments
                  <span className="rounded-full bg-orange-tint px-[7px] py-px text-[11.5px] font-bold text-orange-ink">
                    {openThreads.length}
                  </span>
                </button>
              </div>

              {mobileDraft ? (
                <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pb-2 pt-4 max-lg:px-3.5 lg:hidden">
                  {draftCard}
                </div>
              ) : mobileCommentOnly ? (
                <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pb-2 pt-4 max-lg:px-3.5 lg:hidden">
                  {(() => {
                    const thread = comments.find((entry) => entry.id === activeThread);
                    return thread ? (
                      <ThreadCard
                        path={path}
                        thread={thread}
                        active
                        canComment={canComment}
                        me={me}
                        onFocus={() => setActiveThread(thread.id)}
                        onReload={load}
                        onNotice={setNotice}
                      />
                    ) : null;
                  })()}
                </div>
              ) : null}
              <div
                className={`flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pb-2 pt-4 max-lg:px-3.5 ${mobileCommentOnly || mobileDraft ? "max-lg:hidden" : ""}`}
              >
                {openThreads.length > 0 ? <HandOff ws={ws} slug={artifact.slug} count={openThreads.length} /> : null}
                {tab === "conversation" ? (
                  <ConversationFeed
                    ws={ws}
                    id={id}
                    revisions={revisions}
                    threads={comments}
                    focusThreadId={activeThread}
                    renderThread={(thread) => (
                      <ThreadCard
                        key={thread.id}
                        path={path}
                        thread={thread}
                        active={thread.id === activeThread}
                        canComment={canComment}
                        me={me}
                        onFocus={() => setActiveThread(thread.id)}
                        onReload={load}
                        onNotice={setNotice}
                      />
                    )}
                  />
                ) : null}
                {draftCard}
                {tab === "open"
                  ? openThreads.map((thread) => (
                      <ThreadCard
                        key={thread.id}
                        path={path}
                        thread={thread}
                        active={thread.id === activeThread}
                        canComment={canComment}
                        me={me}
                        onFocus={() => setActiveThread(thread.id)}
                        onReload={load}
                        onNotice={setNotice}
                      />
                    ))
                  : null}
                {tab === "open" && openThreads.length === 0 && !draft ? (
                  <p className="p-6 text-center text-[12.5px] text-muted">
                    No open comments. Select text in the document to start a thread.
                  </p>
                ) : null}
              </div>

              <DocumentComposer
                path={path}
                canComment={canComment}
                onSent={async (threadId) => {
                  await load();
                  setTab("conversation");
                  setActiveThread(threadId);
                }}
                onNotice={setNotice}
                agents={info.workspace?.agents ?? 0}
              />
            </aside>
          </div>
        </div>
      </div>

      {selection ? (
        <div
          ref={toolbarRef}
          className="fixed z-[60] flex -translate-x-1/2 -translate-y-full gap-0.5 rounded-[11px] border border-floating-border bg-floating p-1 shadow-lg max-lg:max-w-[calc(100vw-24px)] max-lg:flex-wrap"
          role="toolbar"
          aria-label="Selection"
          style={{ left: selection.rect.left + selection.rect.width / 2, top: selection.rect.top - 10 }}
        >
          <button
            type="button"
            className="flex h-9 items-center gap-[7px] rounded-lg border-0 bg-transparent px-3 text-[13px] font-medium text-floating-ink hover:bg-floating-active max-lg:px-2.5"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setActiveThread(null);
              setDraft({ selection, askAgent: false });
              setSelection(null);
              setSheetOpen(true);
            }}
          >
            <MessageSquare size={15} /> Comment <kbd className="border-0 p-0 text-[11px] text-floating-muted">C</kbd>
          </button>
          <button
            type="button"
            className="flex h-9 items-center gap-[7px] rounded-lg border-0 bg-indigo px-3 text-[13px] font-semibold text-on-accent hover:bg-indigo-hover max-lg:px-2.5"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setActiveThread(null);
              setDraft({ selection, askAgent: true });
              setSelection(null);
              setSheetOpen(true);
            }}
          >
            <Sparkles size={13} fill="currentColor" /> Ask agent
          </button>
          <button
            type="button"
            className="flex h-9 w-9 items-center justify-center rounded-lg border-0 bg-transparent text-floating-ink hover:bg-floating-active"
            aria-label="Copy link to this passage"
            title="Copy link to this passage"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => copyPassage(selection)}
          >
            <Link2 size={15} />
          </button>
        </div>
      ) : null}

      {toast ? (
        <div
          className="fixed bottom-7 left-1/2 z-[80] flex max-w-[calc(100%-32px)] animate-rise items-center gap-3.5 rounded-2xl border border-floating-border bg-floating px-2.5 py-2.5 pl-4 text-[13.5px] text-floating-ink shadow-lg max-lg:bottom-[76px] max-sm:flex-wrap"
          role="status"
        >
          <Check size={16} className="flex-none text-floating-green" />
          <span>
            Updated to <span className="font-mono text-floating-muted">v{toast.headSeq}</span>
            {toast.resolved ? ` — ${toast.resolved} comment${toast.resolved === 1 ? "" : "s"} resolved` : ""}
            {toast.added || toast.deleted ? (
              <span className="text-floating-muted">
                {" "}
                · <span className="font-semibold text-floating-green">+{toast.added}</span>{" "}
                <span className="font-semibold text-floating-red">−{toast.deleted}</span>
              </span>
            ) : null}
          </span>
          <Link
            href={`/w/${ws}/a/${id}/history`}
            className="flex h-8 flex-none items-center rounded-lg bg-floating-active px-3 font-semibold text-floating-ink hover:text-floating-ink hover:no-underline"
          >
            See changes
          </Link>
        </div>
      ) : null}

      {notice ? (
        <div
          className="fixed bottom-7 left-1/2 z-[80] flex max-w-[calc(100%-32px)] animate-rise items-center gap-3.5 rounded-2xl border border-floating-border bg-floating px-4 py-2.5 text-[13.5px] text-floating-ink shadow-lg max-lg:bottom-[76px]"
          role="status"
        >
          <Check size={16} className="flex-none text-floating-green" />
          <span>{notice}</span>
        </div>
      ) : null}
    </div>
  );
}

function TocLink({
  heading,
  current,
  count,
  docRef,
  onSelect,
}: {
  heading: { text: string; offset: number };
  current: boolean;
  count: number;
  docRef: React.RefObject<HTMLElement | null>;
  onSelect?: () => void;
}) {
  return (
    <a
      href={`#h-${heading.offset}`}
      className={`flex min-h-[34px] items-center justify-between gap-2 rounded-lg px-2.5 text-[13px] no-underline hover:bg-paper hover:text-ink hover:no-underline ${current ? "bg-paper-2 font-semibold text-ink" : "text-muted"}`}
      onClick={(event) => {
        onSelect?.();
        event.preventDefault();
        docRef.current
          ?.querySelector(`[data-utf16-start="${heading.offset}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }}
    >
      <span className="min-w-0 truncate">{heading.text}</span>
      {count ? <span className="h-[7px] w-[7px] flex-none rounded-full bg-orange" /> : null}
    </a>
  );
}

function countIn(offset: number, nextOffset: number | undefined, threads: Thread[]): number {
  return threads.filter(
    (t) =>
      (t.startOffsetUtf16 ?? -1) >= offset && (t.startOffsetUtf16 ?? -1) < (nextOffset ?? Number.POSITIVE_INFINITY),
  ).length;
}

function parseDeepLink(hash: string, search: string): { start: number; end: number; seq?: number } | null {
  const fromHash = new URLSearchParams(hash.replace(/^#/, ""));
  const fromSearch = new URLSearchParams(search);
  const direct = fromHash.get("at") ?? fromSearch.get("at");
  if (!direct) return null;
  const match = /^(\d+)-(\d+)$/.exec(direct);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end <= start) return null;
  const rawSeq = fromHash.get("seq") ?? fromSearch.get("seq");
  const seq = rawSeq && Number.isInteger(Number(rawSeq)) ? Number(rawSeq) : undefined;
  return { start, end, seq };
}

function HandOff({ ws, slug, count }: { ws: string; slug: string; count: number }) {
  const prompt = `Address all open comments on “${slug}” in ${ws}`;
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  return (
    <section className="flex flex-none flex-col gap-3 rounded-2xl border border-floating-border bg-floating p-4 text-floating-ink">
      <h2 className="text-sm font-semibold">
        {count} open comment{count === 1 ? "" : "s"} {count === 1 ? "is" : "are"} ready for an agent
      </h2>
      <code className="block rounded-[9px] bg-floating-active px-3 py-2.5 font-mono text-xs leading-[1.55] text-floating-ink [overflow-wrap:anywhere]">
        {prompt}
      </code>
      {showHelp ? (
        <p className="text-[12.5px] leading-snug text-floating-muted">
          Paste it into Claude Code, Cursor or any MCP client. The agent reads every open thread inline and resolves
          them in one atomic patch.
        </p>
      ) : null}
      {failed ? (
        <p className="text-[12.5px] text-floating-red">Could not copy — select the prompt and copy it manually.</p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="button"
          className="h-[38px] flex-1 rounded-[9px] border-0 bg-indigo text-[13px] font-semibold text-on-accent hover:bg-indigo-hover"
          onClick={() => {
            setFailed(false);
            void copyText(prompt)
              .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
              .catch(() => setFailed(true));
          }}
        >
          {copied ? "Copied" : "Copy prompt"}
        </button>
        <button
          type="button"
          className="h-[38px] rounded-[9px] border border-floating-border bg-transparent px-3 text-[13px] font-medium text-floating-ink hover:bg-floating-active"
          aria-pressed={showHelp}
          onClick={() => setShowHelp((value) => !value)}
        >
          How it works
        </button>
      </div>
    </section>
  );
}

function ConversationFeed({
  ws,
  id,
  revisions,
  threads,
  focusThreadId,
  renderThread,
}: {
  ws: string;
  id: string;
  revisions: Revision[];
  threads: Thread[];
  focusThreadId?: string | null;
  renderThread: (thread: Thread) => React.ReactNode;
}) {
  const today = new Date().setHours(0, 0, 0, 0);
  const patchItems = revisions
    .filter((rev) => rev.seq > 1)
    .map((rev) => ({ kind: "patch" as const, at: rev.createdAt, rev }));
  const threadItems = threads.map((thread) => ({
    kind: "thread" as const,
    at: thread.updatedAt || thread.createdAt,
    thread,
  }));
  const all = [...patchItems, ...threadItems].sort((a, b) => b.at - a.at);
  const items = all.slice(0, 40);
  // A thread opened from "Needs you" stays reachable even when it is older than the feed cap.
  const focused = focusThreadId ? all.find((item) => item.kind === "thread" && item.thread.id === focusThreadId) : null;
  if (focused && !items.includes(focused)) items.unshift(focused);
  return (
    <>
      {items.map((item, index) => {
        const isToday = item.at >= today;
        const prev = items[index - 1];
        const needsDivider = index === 0 || (prev ? prev.at >= today !== isToday : false);
        return (
          <div key={item.kind === "patch" ? `p-${item.rev.id}` : item.thread.id} className="flex flex-col gap-2">
            {needsDivider ? (
              <div className="flex items-center gap-2.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted before:h-px before:flex-1 before:bg-line before:content-[''] after:h-px after:flex-1 after:bg-line after:content-['']">
                {isToday ? "Today" : "Earlier"}
              </div>
            ) : null}
            {item.kind === "patch" ? <PatchEntry ws={ws} id={id} revision={item.rev} /> : renderThread(item.thread)}
          </div>
        );
      })}
      {items.length === 0 ? (
        <p className="p-6 text-center text-[12.5px] text-muted">
          Nothing here yet. Start with a message to everyone on this document.
        </p>
      ) : null}
    </>
  );
}

function PatchEntry({ ws, id, revision }: { ws: string; id: string; revision: Revision }) {
  const added = revision.linesAdded ?? 0;
  const deleted = revision.linesDeleted ?? 0;
  const total = Math.max(1, added + deleted);
  const resolved = revision.resolvedThreadIds.length;
  return (
    <div className="flex items-start gap-2.5">
      <Avatar name={revision.authorName} agent={revision.authorType === "agent"} size={30} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="text-[13.5px] leading-[1.45]">
          <strong className="font-semibold">{revision.authorName}</strong>{" "}
          <span className="text-ink-2">edited the document</span>{" "}
          <span className="text-muted">· {timeAgo(revision.createdAt)}</span>
        </span>
        <Link
          href={`/w/${ws}/a/${id}/history?seq=${revision.seq}`}
          className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 text-ink no-underline hover:text-ink hover:no-underline hover:shadow-sm"
        >
          <span className="flex justify-between gap-2 text-xs">
            <span className="font-mono text-ink-2">
              v{revision.parentSeq} → v{revision.seq}
            </span>
            <span>
              <span className="font-semibold text-green">+{added}</span>{" "}
              <span className="font-semibold text-red">−{deleted}</span>
            </span>
          </span>
          <span className="text-sm font-semibold leading-snug">{revision.label ?? "Update"}</span>
          <span className="flex h-1 gap-[3px]" aria-hidden="true">
            <span className="rounded-sm bg-green" style={{ flex: Math.max(1, Math.round((added / total) * 12)) }} />
            <span className="rounded-sm bg-red" style={{ flex: Math.max(1, Math.round((deleted / total) * 12)) }} />
            <span className="rounded-sm bg-line-soft" style={{ flex: 12 }} />
          </span>
          {resolved ? (
            <span className="flex items-center gap-1.5 text-[12.5px] text-green-ink">
              <Check size={13} /> Resolved {resolved} comment{resolved === 1 ? "" : "s"}
            </span>
          ) : null}
        </Link>
      </div>
    </div>
  );
}

function DraftCard({
  draft,
  onCancel,
  onSubmit,
}: {
  draft: { selection: SourceSelection; askAgent: boolean };
  onCancel: () => void;
  onSubmit: (body: string, mentions: string[]) => Promise<void>;
}) {
  const [body, setBody] = useState("");
  const [agent, setAgent] = useState(draft.askAgent);
  const [error, setError] = useState<string | null>(null);
  return (
    <section className={`${threadCard} ${threadCardActive}`}>
      <span className={quoteBlock}>“{draft.selection.quote.slice(0, 160)}”</span>
      <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
        {agent ? "Ask the agent" : "Comment"}
        <textarea
          // biome-ignore lint/a11y/noAutofocus: the composer opens from an explicit click
          autoFocus
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder={agent ? "What should the agent change here?" : "Leave a comment…  type @ to bring in an agent"}
          className="min-h-16 rounded-[10px] border border-field-strong bg-surface px-2.5 py-2 text-sm text-ink"
        />
      </label>
      <label className="flex items-center gap-2 text-[12.5px] text-muted">
        <input type="checkbox" checked={agent} onChange={(event) => setAgent(event.target.checked)} /> Ask an agent
      </label>
      {error ? <p className="text-[12.5px] text-red">{error}</p> : null}
      <div className="flex justify-end gap-2 [&>button]:h-[34px] [&>button]:px-3 [&>button]:text-[13px]">
        <button type="button" className={btnOutline} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className={btnDark}
          disabled={!body.trim()}
          onClick={() =>
            onSubmit(
              agent && !body.includes("@") ? `@agent ${body.trim()}` : body.trim(),
              agent ? ["agent"] : [],
            ).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
          }
        >
          Comment
        </button>
      </div>
    </section>
  );
}

function ThreadCard({
  path,
  thread,
  active,
  canComment,
  me,
  onFocus,
  onReload,
  onNotice,
}: {
  path: string;
  thread: Thread;
  active: boolean;
  canComment: boolean;
  me: Me;
  onFocus: () => void;
  onReload: () => Promise<ArtifactResponse | null>;
  onNotice: (message: string) => void;
}) {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const question = [...thread.messages].reverse().find((m) => m.choices && m.choices.length > 0);
  const answered = question?.answeredChoice ?? null;
  const answeredMessage = thread.messages.find(
    (m) => m.bodyMarkdown === `Answer: ${answered}` && m.authorType !== "agent",
  );

  const replyRef = useRef<HTMLTextAreaElement>(null);

  /** Returns true only when the mutation landed, so success notices never follow a failure. */
  const run = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await patch(`${path}/comments/${thread.id}`, body);
      await onReload();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.code.replaceAll("_", " ") : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: clicking the card focuses it; the reply box and buttons are keyboard reachable
    <article
      id={`thread-${thread.id}`}
      className={`${threadCard} ${active ? threadCardActive : ""} ${thread.status === "resolved" ? "bg-pane" : ""} ${thread.status === "orphaned" ? "border-[var(--color-callout-danger-border)]" : ""}`}
      onClick={onFocus}
    >
      <div className="flex items-center gap-2 text-xs text-muted">
        <strong className="font-semibold text-ink-2">
          {thread.anchorKind === "document" ? "Everyone" : (thread.sectionHeading?.replace(/^#+\s*/, "") ?? "Document")}
        </strong>
        {thread.status !== "open" ? (
          <span
            className={`ml-auto inline-flex rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${thread.status === "orphaned" ? "bg-red-tint text-red-ink" : "bg-green-tint text-green-ink"}`}
          >
            {thread.status === "resolved"
              ? `Resolved in v${thread.resolvedInSeq ?? ""}`
              : "Orphaned — re-attach or close"}
          </span>
        ) : null}
      </div>
      {thread.anchorKind === "document" ? null : (
        <blockquote className={quoteBlock}>“{thread.quoteExact?.slice(0, 160) ?? ""}”</blockquote>
      )}
      {thread.messages.map((message) => (
        <div key={message.id} className={messageRow}>
          <Avatar name={message.authorName} agent={message.authorType === "agent"} size={30} />
          <div className="flex min-w-0 flex-col gap-[3px]">
            <span className={messageMeta}>
              <strong className="font-semibold">{message.authorId === me.user.id ? "You" : message.authorName}</strong>{" "}
              <span>· {timeAgo(message.createdAt)}</span>
            </span>
            <span className={messageText}>{message.bodyMarkdown}</span>
            {message.choices?.length ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {message.choices.map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    className="h-8 rounded-full border border-indigo-line bg-indigo-soft px-3 text-[12.5px] font-medium text-indigo-ink hover:bg-indigo-tint aria-pressed:border-indigo aria-pressed:bg-indigo aria-pressed:text-on-accent"
                    aria-pressed={message.answeredChoice === choice}
                    disabled={busy || !!message.answeredChoice || !canComment}
                    onClick={(event) => {
                      event.stopPropagation();
                      void run({ answerChoice: choice }).then((ok) => ok && onNotice("Answer sent to the agent"));
                    }}
                  >
                    {choice}
                  </button>
                ))}
              </div>
            ) : null}
            {message.answeredChoice ? (
              <span className="pt-1 text-[12.5px] text-indigo-ink">
                You chose “{message.answeredChoice}” — sent to the agent
                {answeredMessage ? ` · ${timeAgo(answeredMessage.createdAt)}` : ""}.
              </span>
            ) : null}
          </div>
        </div>
      ))}
      {canComment && thread.status === "open" && active ? (
        <>
          <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
            Reply
            <textarea
              ref={replyRef}
              rows={2}
              value={reply}
              onChange={(event) => setReply(event.target.value)}
              placeholder="Reply…  type @ to bring in an agent"
              className="min-h-16 rounded-[10px] border border-field-strong bg-surface px-2.5 py-2 text-sm text-ink"
            />
          </label>
          <div className="flex justify-end gap-2 [&>button]:h-[34px] [&>button]:px-3 [&>button]:text-[13px]">
            <button
              type="button"
              className={btnOutline}
              disabled={busy}
              onClick={() => {
                setReply((value) => (value.startsWith("@") ? value : `@agent ${value}`.trimEnd()));
                replyRef.current?.focus();
              }}
            >
              <Sparkles size={13} className="text-indigo" fill="currentColor" /> Ask agent
            </button>
            <button
              type="button"
              className={btnOutline}
              disabled={busy}
              onClick={() => {
                void run({ action: "resolve" }).then((ok) => ok && onNotice("Comment resolved"));
              }}
            >
              Resolve
            </button>
            <button
              type="button"
              className={btnPrimary}
              disabled={busy || !reply.trim()}
              onClick={() => {
                void run({ action: "reply", bodyMarkdown: reply.trim() }).then((ok) => ok && setReply(""));
              }}
            >
              Reply
            </button>
          </div>
        </>
      ) : null}
      {thread.status !== "open" && canComment ? (
        <div className="flex justify-end gap-2 [&>button]:h-[34px] [&>button]:px-3 [&>button]:text-[13px]">
          <button
            type="button"
            className={btnOutline}
            disabled={busy}
            onClick={() => void run({ action: "reopen" }).then((ok) => ok && onNotice("Comment re-attached"))}
          >
            {thread.status === "orphaned" ? "Reattach" : "Reopen"}
          </button>
          {thread.status === "orphaned" ? (
            <button
              type="button"
              className={btnOutline}
              disabled={busy}
              onClick={() => void run({ action: "resolve" }).then((ok) => ok && onNotice("Comment closed"))}
            >
              Close
            </button>
          ) : null}
        </div>
      ) : null}
      {thread.status === "orphaned" && !error ? (
        <p className="text-[12.5px] text-muted">
          Reattach finds the original quote again. If that text is gone for good, select the new passage and comment
          there, then close this one.
        </p>
      ) : null}
      {error ? <p className="text-[12.5px] text-red">{error}</p> : null}
    </article>
  );
}

function DocumentComposer({
  path,
  canComment,
  onSent,
  onNotice,
  agents,
}: {
  path: string;
  canComment: boolean;
  onSent: (threadId: string) => Promise<void>;
  onNotice: (message: string) => void;
  agents: number;
}) {
  const [body, setBody] = useState("");
  const [showMentions, setShowMentions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const send = async () => {
    if (!body.trim() || !canComment) return;
    setBusy(true);
    setError(null);
    try {
      const { thread } = await post<{ thread: Thread }>(`${path}/comments`, {
        anchorKind: "document",
        bodyMarkdown: body.trim(),
        ...(body.includes("@") ? { mentions: ["agent"] } : {}),
      });
      setBody("");
      setShowMentions(false);
      await onSent(thread.id);
      onNotice("Message sent to everyone on this document");
    } catch (err) {
      setError(err instanceof ApiError ? err.code.replaceAll("_", " ") : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-none border-t border-line bg-surface px-4 pb-4 pt-3 max-lg:px-3.5">
      {showMentions ? (
        <div className="flex flex-wrap gap-1.5 px-0.5 pt-2" title="Mention an agent">
          <button
            type="button"
            className="h-7 rounded-full border border-field bg-surface px-2.5 text-[12.5px] text-ink hover:border-indigo-line hover:text-indigo-ink"
            onClick={() => {
              setBody((value) => (value.includes("@") ? value : `${value}@agent `.trimStart()));
              setShowMentions(false);
              inputRef.current?.focus();
            }}
          >
            {agents ? `Agent · ${agents} connected` : "Agent"}
          </button>
          <button
            type="button"
            className="h-7 rounded-full border border-field bg-surface px-2.5 text-[12.5px] text-ink hover:border-indigo-line hover:text-indigo-ink"
            onClick={() => {
              setShowMentions(false);
              inputRef.current?.focus();
            }}
          >
            Everyone
          </button>
        </div>
      ) : null}
      <div className="flex items-center gap-2 rounded-xl border border-field-strong bg-surface py-1.5 pl-3.5 pr-1.5 focus-within:border-indigo focus-within:ring-[3px] focus-within:ring-indigo-tint">
        <input
          ref={inputRef}
          type="text"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder="Message everyone on this doc…"
          aria-label="Message everyone on this doc"
          disabled={!canComment || busy}
          className="h-[34px] min-h-[34px] min-w-0 flex-1 border-0 bg-transparent p-0 text-sm text-ink outline-none placeholder:text-faint"
        />
        <button
          type="button"
          className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-lg border-0 bg-indigo-tint text-indigo"
          aria-label="Mention an agent"
          title="Mention an agent"
          onClick={() => setShowMentions((value) => !value)}
        >
          <Sparkles size={14} fill="currentColor" />
        </button>
        <button
          type="button"
          className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-lg border-0 bg-ink text-surface"
          aria-label="Send"
          title="Send"
          disabled={!body.trim() || busy}
          onClick={() => void send()}
        >
          <Send size={15} />
        </button>
      </div>
      {error ? <p className="mt-1 text-[12.5px] text-red">{error}</p> : null}
    </div>
  );
}
