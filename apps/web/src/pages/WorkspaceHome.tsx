import { AlertTriangle, Check, FolderPlus, MessageSquare, Plus, Search, Sparkles, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  type Artifact,
  api,
  type Folder,
  type Me,
  type NeedItem,
  patch,
  post,
  type SearchResults,
  type Workspace,
} from "../api";
import { Link, navigate, usePath } from "../router";
import { AppRail, useShellInfo } from "../shell";
import { btnDark, btnOutline, card, chipOff, chipOn, field, skeleton, timeAgo } from "../ui";

type View = "updates" | "favorites" | "recent";
type Filter = "all" | "unread" | "open" | "agent";

const FILTER_LABELS: [Filter, string][] = [
  ["all", "All"],
  ["unread", "Unread"],
  ["open", "Open comments"],
  ["agent", "Changed by agents"],
];

const sideLink =
  "flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-ink no-underline hover:bg-paper-2 hover:text-ink hover:no-underline";

/** Board 01: folder sidebar, ⌘K search, Needs you cards and the Updates feed (all stateless D1 reads). */
export function WorkspaceHome({ ws, me }: { ws: string; me: Me; onWorkspacesChanged: () => void }) {
  const path = usePath();
  const params = useMemo(() => new URLSearchParams(path.split("?")[1] ?? ""), [path]);
  const viewParam = params.get("view");
  const view: View = viewParam === "favorites" || viewParam === "recent" ? viewParam : "updates";
  const filter = (["all", "unread", "open", "agent"] as const).includes(params.get("filter") as Filter)
    ? (params.get("filter") as Filter)
    : "all";
  const folder = params.get("folder");

  const info = useShellInfo(ws);
  const [workspace, setWorkspace] = useState<Workspace | null>(info.workspace);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  const [needs, setNeeds] = useState<NeedItem[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [creating, setCreating] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const updatesRequest = useRef(0);
  const wsRef = useRef(ws);
  const searchRequest = useRef(0);

  useEffect(() => {
    api<{ workspace: Workspace }>(`/v1/workspaces/${ws}`).then((r) => {
      if (wsRef.current === ws) setWorkspace(r.workspace);
    });
  }, [ws]);

  const loadFolders = useCallback(
    () => api<{ folders: Folder[] }>(`/v1/workspaces/${ws}/folders`).then((r) => setFolders(r.folders)),
    [ws],
  );
  useEffect(() => {
    void loadFolders();
    api<{ items: NeedItem[] }>(`/v1/workspaces/${ws}/needs-you`).then((r) => {
      if (wsRef.current === ws) setNeeds(r.items);
    });
  }, [ws, loadFolders]);

  // Switching workspace starts from a clean slate: no stale role, cards or rows.
  useEffect(() => {
    wsRef.current = ws;
    setWorkspace(null);
    setFolders([]);
    setArtifacts(null);
    setNeeds([]);
    updatesRequest.current += 1;
  }, [ws]);

  useEffect(() => {
    const search = new URLSearchParams({ view, filter });
    if (folder) search.set("folder", folder);
    const request = ++updatesRequest.current;
    api<{ artifacts: Artifact[] }>(`/v1/workspaces/${ws}/updates?${search.toString()}`)
      .then((r) => {
        if (request === updatesRequest.current) setArtifacts(r.artifacts);
      })
      .catch(() => {
        if (request === updatesRequest.current) setArtifacts([]);
      });
  }, [ws, view, filter, folder]);

  useEffect(() => {
    if (params.get("focus") === "search") searchRef.current?.focus();
  }, [params]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      searchRequest.current += 1;
      setResults(null);
      return;
    }
    const request = ++searchRequest.current;
    const timer = setTimeout(() => {
      api<SearchResults>(`/v1/workspaces/${ws}/search?q=${encodeURIComponent(q)}`)
        .then((next) => {
          if (request === searchRequest.current) setResults(next);
        })
        .catch(() => {
          if (request === searchRequest.current) setResults(null);
        });
    }, 180);
    return () => clearTimeout(timer);
  }, [query, ws]);

  async function resolveReview(item: NeedItem, status: "resolved" | "dismissed") {
    if (!item.reviewRequestId) return;
    try {
      await patch(`/v1/workspaces/${ws}/review-requests/${item.reviewRequestId}`, { status });
      setNeeds((list) => list.filter((entry) => entry.reviewRequestId !== item.reviewRequestId));
      setReviewError(null);
    } catch (err) {
      // Leave the card in place so the user can retry, and say why it stayed.
      setReviewError(err instanceof ApiError ? err.code.replaceAll("_", " ") : "Review request update failed");
    }
  }

  const role = workspace?.role ?? me.workspaces.find((w) => w.slug === ws)?.role;
  const canWrite = role === "owner" || role === "editor";
  const canReview = !!role && role !== "viewer";
  const workspaceLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of me.workspaces) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
    return new Map(
      me.workspaces.map((entry) => {
        if ((counts.get(entry.name) ?? 0) <= 1) return [entry.id, entry.name];
        const label = entry.slug.toLowerCase().startsWith(entry.name.toLowerCase())
          ? entry.slug
          : `${entry.name} (${entry.slug})`;
        return [entry.id, label];
      }),
    );
  }, [me.workspaces]);
  const unreadCount = info.unread || (artifacts ?? []).filter((a) => a.unread).length;
  const viewLabel = view === "favorites" ? "Favourites" : view === "recent" ? "Recent" : "Updates";
  const activeFolder = folders.find((f) => f.id === folder);

  return (
    <div className="flex min-h-screen bg-paper">
      <AppRail ws={ws} me={me} active="home" info={info} />
      <div className="flex min-w-0 flex-1 max-lg:pb-[60px]">
        <nav
          className="hidden min-w-[200px] max-w-[236px] flex-[0_1_236px] flex-col gap-[22px] border-r border-line px-3 py-5 lg:flex"
          aria-label="Folders"
        >
          <div className="px-2.5">
            {me.workspaces.length > 1 ? (
              <select
                aria-label="Switch workspace"
                value={ws}
                onChange={(event) => navigate(`/w/${event.target.value}`)}
                className="block w-full cursor-pointer truncate rounded border-0 bg-transparent py-0 pl-0 pr-7 text-[15px] font-bold text-ink [background-position:right_4px_center] focus-visible:outline-offset-4"
              >
                {me.workspaces.map((entry) => (
                  <option key={entry.id} value={entry.slug}>
                    {workspaceLabels.get(entry.id) ?? entry.name}
                  </option>
                ))}
              </select>
            ) : (
              <strong className="block text-[15px] font-bold">{workspace?.name ?? ws}</strong>
            )}
            <span className="text-[12.5px] text-muted">
              {workspace?.members ?? "–"} people · {workspace?.agents ?? "–"} agent{workspace?.agents === 1 ? "" : "s"}
            </span>
          </div>
          <ul className="flex list-none flex-col gap-0.5 text-sm">
            <li>
              <Link
                href={`/w/${ws}?view=updates`}
                className={`${sideLink} ${view === "updates" ? "bg-surface font-semibold shadow-sm" : ""}`}
              >
                Updates
                {unreadCount > 0 ? (
                  <span className="ml-auto min-w-5 rounded-full bg-orange px-[7px] py-px text-center text-[11.5px] font-bold text-white">
                    {unreadCount}
                  </span>
                ) : null}
              </Link>
            </li>
            <li>
              <Link
                href={`/w/${ws}?view=favorites`}
                className={`${sideLink} ${view === "favorites" ? "bg-surface font-semibold shadow-sm" : ""}`}
              >
                Favourites
              </Link>
            </li>
            <li>
              <Link
                href={`/w/${ws}?view=recent`}
                className={`${sideLink} ${view === "recent" ? "bg-surface font-semibold shadow-sm" : ""}`}
              >
                Recent
              </Link>
            </li>
          </ul>
          <div>
            <div className="px-2.5 pb-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">
              Folders
            </div>
            <ul className="flex list-none flex-col gap-0.5 text-sm">
              {folders.map((f) => (
                <li key={f.id}>
                  <Link
                    href={`/w/${ws}?view=updates&folder=${encodeURIComponent(f.id)}`}
                    className={`${sideLink} ${folder === f.id ? "bg-surface font-semibold shadow-sm" : ""}`}
                  >
                    <span
                      className="h-2.5 w-2.5 flex-none rounded-[3px]"
                      style={{ background: f.color ?? "#4954D8" }}
                    />
                    <span>{f.name}</span>
                    <span className="ml-auto text-[12.5px] text-muted">{f.artifactCount ?? 0}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {creatingFolder ? (
              <form
                className="flex gap-1.5 px-2.5 pt-1.5"
                onSubmit={async (event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  const name = String(form.get("name") ?? "").trim();
                  if (!name) return;
                  const colors = ["#4954D8", "#2E7A4E", "#D06A12", "#B4321F", "#0E7490"];
                  await post(`/v1/workspaces/${ws}/folders`, {
                    name,
                    color: colors[folders.length % colors.length],
                  }).catch(() => undefined);
                  setCreatingFolder(false);
                  await loadFolders();
                }}
              >
                <input
                  name="name"
                  placeholder="Folder name"
                  aria-label="New folder name"
                  className={`${field} min-h-8 min-w-0 flex-1 px-2 py-1 text-[12.5px]`}
                  // biome-ignore lint/a11y/noAutofocus: the inline folder form opens from an explicit click
                  autoFocus
                />
                <button
                  type="submit"
                  className="min-h-8 rounded-lg border border-field bg-surface px-2.5 text-[12.5px] font-semibold"
                >
                  Add
                </button>
              </form>
            ) : (
              <button
                type="button"
                className={`${sideLink} border-0 bg-transparent disabled:opacity-50`}
                disabled={!canWrite}
                title={canWrite ? undefined : "Editors and owners can create folders"}
                onClick={() => setCreatingFolder(true)}
              >
                <FolderPlus size={16} /> New folder
              </button>
            )}
          </div>
        </nav>

        <main className="min-w-0 flex-[999_1_640px] overflow-x-hidden px-5 pb-12 pt-6 lg:px-9 lg:pb-14 lg:pt-7">
          <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-7">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex flex-1 basis-80 items-center">
                <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3.5 text-muted" />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setQuery("");
                  }}
                  placeholder="Search documents, comments and agents"
                  aria-label="Search documents, comments and agents"
                  className="h-11 w-full rounded-xl border border-field bg-surface pl-[42px] pr-4 text-[14.5px] sm:pr-14"
                />
                <span className="absolute right-3 hidden rounded-md border border-field bg-surface px-1.5 py-0.5 font-mono text-xs text-muted sm:block">
                  ⌘K
                </span>
              </div>
              <button
                type="button"
                className="inline-flex h-11 items-center gap-2 rounded-xl border-0 bg-ink px-4.5 text-sm font-semibold text-white hover:bg-rail-active disabled:opacity-50 max-sm:w-full max-sm:justify-center"
                disabled={!canWrite}
                title={canWrite ? undefined : "Editors and owners can create documents"}
                onClick={() => setCreating(true)}
              >
                <Plus size={16} /> New document
              </button>
            </div>

            <nav
              className="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:hidden"
              aria-label="Workspace views"
            >
              {me.workspaces.length > 1 ? (
                <select
                  aria-label="Switch workspace"
                  value={ws}
                  onChange={(event) => navigate(`/w/${event.target.value}`)}
                  className="h-8 max-w-[180px] shrink-0 cursor-pointer truncate rounded-full border border-field bg-surface pl-3 pr-7 text-[12.5px] font-medium text-ink"
                >
                  {me.workspaces.map((entry) => (
                    <option key={entry.id} value={entry.slug}>
                      {workspaceLabels.get(entry.id) ?? entry.name}
                    </option>
                  ))}
                </select>
              ) : null}
              {(
                [
                  ["updates", "Updates"],
                  ["favorites", "Favourites"],
                  ["recent", "Recent"],
                ] as const
              ).map(([key, label]) => (
                <Link
                  key={key}
                  href={`/w/${ws}?view=${key}`}
                  className={`min-h-8 whitespace-nowrap rounded-full border px-3 py-1 text-[12.5px] no-underline ${
                    view === key ? "border-ink bg-ink font-semibold text-white" : "border-field bg-surface text-ink"
                  }`}
                >
                  {label}
                </Link>
              ))}
              {folders.map((entry) => (
                <Link
                  key={entry.id}
                  href={`/w/${ws}?view=updates&folder=${encodeURIComponent(entry.id)}`}
                  className={`flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-[12.5px] no-underline ${
                    folder === entry.id
                      ? "border-ink bg-ink font-semibold text-white"
                      : "border-field bg-surface text-ink"
                  }`}
                >
                  <span className="h-2 w-2 rounded-[2px]" style={{ background: entry.color ?? "#4954D8" }} />
                  {entry.name}
                </Link>
              ))}
              <button
                type="button"
                className="min-h-8 whitespace-nowrap rounded-full border border-field bg-surface px-3 py-1 text-[12.5px] text-ink disabled:opacity-50"
                disabled={!canWrite}
                onClick={() => setCreatingFolder(true)}
              >
                + Folder
              </button>
            </nav>

            {results ? <SearchPanel ws={ws} results={results} /> : null}

            {needs.length > 0 ? (
              <section aria-labelledby="needs">
                <h1 id="needs" className="mb-3.5 text-3xl font-extrabold tracking-[-0.03em] max-lg:text-[26px]">
                  Needs you
                </h1>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-3.5 max-sm:grid-cols-1">
                  {needs.map((item) => (
                    <NeedCard
                      key={`${item.kind}-${item.threadId ?? item.reviewRequestId}`}
                      ws={ws}
                      item={item}
                      canReview={canReview}
                      onReviewResolved={(status) => void resolveReview(item, status)}
                    />
                  ))}
                </div>
                {reviewError ? (
                  <p role="status" className="mt-2 text-[12.5px] text-red">
                    Review request not updated: {reviewError}
                  </p>
                ) : null}
              </section>
            ) : null}

            <section aria-labelledby="updates">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h2 id="updates" className="text-xl font-bold tracking-[-0.02em]">
                  {viewLabel}
                  {activeFolder ? <span className="text-muted"> · {activeFolder.name}</span> : null}
                </h2>
                {/* biome-ignore lint/a11y/useSemanticElements: a chip group is a toolbar of toggle buttons, not a form fieldset */}
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter">
                  {FILTER_LABELS.map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={filter === key ? chipOn : chipOff}
                      aria-pressed={filter === key}
                      onClick={() => {
                        const search = new URLSearchParams({ view, filter: key });
                        if (folder) search.set("folder", folder);
                        navigate(`/w/${ws}?${search.toString()}`, { replace: true });
                      }}
                    >
                      {key === "unread" && unreadCount > 0 ? `${label} · ${unreadCount}` : label}
                    </button>
                  ))}
                </div>
              </div>

              {!artifacts ? (
                <ul className={`${card} list-none overflow-hidden p-0`} aria-busy="true" aria-label="Loading documents">
                  {[0, 1, 2, 3].map((row) => (
                    <li
                      key={row}
                      className="flex items-center gap-3.5 border-b border-line-soft px-4 py-3.5 last:border-b-0"
                    >
                      <span className={`${skeleton} h-9 w-8 flex-none`} />
                      <div className="flex min-w-0 flex-1 flex-col gap-2">
                        <span className={`${skeleton} h-4 w-2/5`} />
                        <span className={`${skeleton} h-3 w-3/5`} />
                      </div>
                      <span className={`${skeleton} h-4 w-16 flex-none`} />
                    </li>
                  ))}
                </ul>
              ) : artifacts.length === 0 ? (
                <div className={`${card} px-6 py-8 text-center text-sm text-muted`}>
                  {query.trim()
                    ? "No documents match that search."
                    : view === "favorites"
                      ? "Nothing in Favourites yet. Star a document to keep it here."
                      : "Nothing here yet. Ask an agent to publish with artifact_create, or create one."}
                </div>
              ) : (
                <ul className={`${card} list-none overflow-hidden p-0`}>
                  {artifacts.map((artifact) => (
                    <UpdateRow key={artifact.id} ws={ws} artifact={artifact} />
                  ))}
                </ul>
              )}
            </section>
          </div>
        </main>
      </div>

      {creatingFolder ? (
        <FolderDialog
          ws={ws}
          onClose={() => setCreatingFolder(false)}
          onCreated={async () => {
            setCreatingFolder(false);
            await loadFolders();
          }}
        />
      ) : null}

      {creating ? (
        <NewDocumentDialog ws={ws} folders={folders} onClose={() => setCreating(false)} onCreated={loadFolders} />
      ) : null}
    </div>
  );
}

function NeedCard({
  ws,
  item,
  canReview,
  onReviewResolved,
}: {
  ws: string;
  item: NeedItem;
  canReview: boolean;
  onReviewResolved: (status: "resolved" | "dismissed") => void;
}) {
  const href = `/w/${ws}/a/${item.artifactSlug}${item.threadId ? `?thread=${encodeURIComponent(item.threadId)}` : ""}`;
  const shell =
    "flex flex-col gap-3 rounded-2xl border border-line bg-surface p-[18px] text-ink no-underline transition-shadow hover:border-field-strong hover:text-ink hover:no-underline hover:shadow-md";
  const kind = "flex items-center gap-2 text-[12.5px] font-semibold";
  const icon = "flex h-6 w-6 flex-none items-center justify-center rounded-full";
  const text = "text-[15px] leading-normal";
  const meta = "text-[12.5px] text-muted";
  if (item.kind === "agent_question") {
    return (
      <Link href={href} className={shell}>
        <span className={`${kind} text-indigo-ink`}>
          <span className={`${icon} bg-indigo text-white`}>
            <Sparkles size={11} fill="currentColor" aria-hidden="true" />
          </span>
          Agent is waiting for an answer
        </span>
        <span className={text}>“{item.lastMessage ?? "A question about this document"}”</span>
        <span className={meta}>
          {item.artifactTitle}
          {item.sectionHeading ? ` · § ${item.sectionHeading.replace(/^#+\s*/, "")}` : ""}
        </span>
      </Link>
    );
  }
  if (item.kind === "review_request") {
    return (
      <div className={`${shell} gap-2`}>
        <Link href={href} className="flex flex-col gap-3 text-ink no-underline hover:text-ink hover:no-underline">
          <span className={`${kind} text-orange-ink`}>
            <span className={`${icon} bg-orange-tint text-orange-ink`}>
              <MessageSquare size={12} aria-hidden="true" />
            </span>
            Review requested{item.requestedByName ? ` by ${item.requestedByName}` : ""}
          </span>
          <span className={text}>{item.artifactTitle}</span>
          <span className={meta}>Waiting for your review · open the document to comment</span>
        </Link>
        {canReview ? (
          <div className="flex gap-2">
            <button type="button" className={btnOutline} onClick={() => onReviewResolved("resolved")}>
              <Check size={14} /> Done
            </button>
            <button type="button" className={btnOutline} onClick={() => onReviewResolved("dismissed")}>
              Dismiss
            </button>
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <Link href={href} className={shell}>
      <span className={`${kind} text-red-ink`}>
        <span className={`${icon} bg-red-tint text-red-ink`}>
          <AlertTriangle size={12} aria-hidden="true" />
        </span>
        A comment lost its text
      </span>
      <span className={text}>
        {item.quoteExact
          ? `“${item.quoteExact.slice(0, 90)}” is gone.`
          : "The passage a comment was pinned to is gone."}
      </span>
      <span className={meta}>{item.artifactTitle} · re-attach it or close it</span>
    </Link>
  );
}

function UpdateRow({ ws, artifact }: { ws: string; artifact: Artifact }) {
  const activity = artifact.lastActivity;
  const editors = artifact.activeEditors ?? [];
  const actorType = editors.length ? "user" : (activity?.actorType ?? artifact.updatedByType ?? "user");
  const what = editors.length
    ? `${editors.join(", ")} ${editors.length === 1 ? "is" : "are"} editing now`
    : (activity?.summary ??
      `${artifact.updatedByName ?? "Someone"} updated this document ${timeAgo(activity?.at ?? artifact.updatedAt)}`);
  return (
    <li className="border-t border-line-soft first:border-t-0">
      <Link
        href={`/w/${ws}/a/${artifact.slug}`}
        className="flex flex-wrap items-center gap-3.5 px-5 py-4 text-ink no-underline hover:bg-[#FAF9F7] hover:text-ink hover:no-underline max-lg:gap-2.5 max-lg:px-4 max-lg:py-3.5"
      >
        <span
          className={`h-2 w-2 flex-none rounded-full ${artifact.unread ? "bg-orange" : "bg-transparent"}`}
          aria-hidden="true"
        />
        <span
          className="flex h-[46px] w-[38px] flex-none flex-col gap-[3px] rounded-md border border-line bg-[#FAF9F7] px-1.5 py-[7px]"
          aria-hidden="true"
        >
          <span className="h-[3px] w-[70%] rounded-sm" style={{ background: artifact.folder?.color ?? "#DCDAD5" }} />
          <span className="h-0.5 rounded-sm bg-field-strong" />
          <span className="h-0.5 rounded-sm bg-field-strong" />
          <span className="h-0.5 w-[60%] rounded-sm bg-field-strong" />
        </span>
        <span className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
          <span className={`truncate text-[15px] ${artifact.unread ? "font-bold" : "font-medium"}`}>
            {artifact.title}
          </span>
          <span className="flex items-center gap-1.5 text-[13.5px] text-ink-2">
            <span
              className={`h-[7px] w-[7px] flex-none rounded-full ${actorType === "agent" ? "bg-indigo" : "bg-orange"}`}
              aria-hidden="true"
            />
            {what}
          </span>
        </span>
        <span className="flex items-center gap-3.5 text-[12.5px] text-muted max-lg:w-full max-lg:justify-between max-lg:pl-[18px]">
          {artifact.openCommentCount > 0 ? (
            <span className="whitespace-nowrap rounded-full bg-orange-soft px-[9px] py-[3px] text-xs font-bold text-orange-ink">
              {artifact.openCommentCount} open
            </span>
          ) : (
            <span className="w-[52px] text-center">—</span>
          )}
          <span className="font-mono text-xs">seq {artifact.headSeq}</span>
          <span className="w-16 text-right max-lg:w-auto">{timeAgo(activity?.at ?? artifact.updatedAt)}</span>
        </span>
      </Link>
    </li>
  );
}

function SearchPanel({ ws, results }: { ws: string; results: SearchResults }) {
  const empty = results.documents.length === 0 && results.comments.length === 0 && results.agents.length === 0;
  const hit =
    "flex flex-col gap-0.5 rounded-lg px-2.5 py-2 text-ink no-underline hover:bg-paper hover:text-ink hover:no-underline";
  return (
    <section className={`${card} flex flex-col gap-2.5 p-3 shadow-md`} aria-label="Search results">
      {empty ? <p className="text-[12.5px] text-muted">No matches for “{results.query}”.</p> : null}
      {results.documents.length ? (
        <div>
          <h3 className="mx-2 my-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">Documents</h3>
          {results.documents.map((doc) => (
            <Link key={doc.id} href={`/w/${ws}/a/${doc.slug}`} className={hit}>
              <span>
                <strong>{doc.title}</strong>
                {doc.folder_name ? <span className="text-[12.5px] text-muted"> · {doc.folder_name}</span> : null}
              </span>
              <small className="line-clamp-2 text-[12.5px] text-muted">{stripBrackets(doc.snippet)}</small>
            </Link>
          ))}
        </div>
      ) : null}
      {results.comments.length ? (
        <div>
          <h3 className="mx-2 my-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">Comments</h3>
          {results.comments.map((comment) => (
            <Link
              key={comment.id}
              href={`/w/${ws}/a/${comment.artifact_slug}?thread=${encodeURIComponent(comment.thread_id)}`}
              className={hit}
            >
              <span>
                <strong>{comment.author_name}</strong>
                <span className="text-[12.5px] text-muted"> on {comment.artifact_title}</span>
              </span>
              <small className="line-clamp-2 text-[12.5px] text-muted">{comment.body_markdown}</small>
            </Link>
          ))}
        </div>
      ) : null}
      {results.agents.length ? (
        <div>
          <h3 className="mx-2 my-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">
            People and agents
          </h3>
          {results.agents.map((agent) => (
            <span key={agent.id} className={hit}>
              <span>
                <strong>{agent.name}</strong>
                <span className="text-[12.5px] text-muted">
                  {" "}
                  · {agent.kind === "agent" ? "agent" : "person"} · {agent.role}
                </span>
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function stripBrackets(snippet: string): string {
  return snippet.replaceAll("[", "").replaceAll("]", "").trim();
}

function NewDocumentDialog({
  ws,
  folders,
  onClose,
  onCreated,
}: {
  ws: string;
  folders: Folder[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = String(form.get("title") ?? "").trim();
    if (!title) return;
    setBusy(true);
    try {
      const folderName = String(form.get("folder") ?? "");
      const res = await post<{ artifact: Artifact }>(`/v1/workspaces/${ws}/artifacts`, {
        title,
        contentMarkdown: String(form.get("content") ?? `# ${title}\n\n`),
        ...(folderName ? { folder: folderName } : {}),
      });
      onCreated();
      navigate(`/w/${ws}/a/${res.artifact.slug}`);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-[#16181D]/30 p-5">
      <form
        className="flex max-h-[calc(100vh-40px)] w-[min(520px,100%)] flex-col gap-4 overflow-y-auto rounded-2xl bg-surface p-6 shadow-lg"
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-doc"
      >
        <div className="flex items-center justify-between">
          <h2 id="new-doc" className="text-xl font-bold tracking-[-0.01em]">
            New document
          </h2>
          <button
            type="button"
            className="inline-flex h-8.5 w-8.5 items-center justify-center rounded-lg border-0 bg-transparent text-ink-2 hover:bg-paper-2"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>
        <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
          Title
          <input
            name="title"
            required
            placeholder="What is this document about?"
            className={`${field} text-sm`}
            // biome-ignore lint/a11y/noAutofocus: the dialog opens from an explicit click
            autoFocus
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
          Folder
          <select name="folder" defaultValue="" className={`${field} text-sm`}>
            <option value="">No folder</option>
            {folders.map((f) => (
              <option key={f.id} value={f.name}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
          Markdown
          <textarea name="content" rows={8} defaultValue={"# Untitled\n\n"} className={`${field} text-sm`} />
        </label>
        {error ? <p className="text-[12.5px] text-red">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnOutline} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={btnDark} disabled={busy}>
            <Check size={16} /> {busy ? "Creating…" : "Create document"}
          </button>
        </div>
      </form>
    </div>
  );
}

function FolderDialog({ ws, onClose, onCreated }: { ws: string; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-[#16181D]/30 p-5 lg:hidden">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-folder"
        className="flex w-[min(380px,100%)] flex-col gap-4 rounded-2xl bg-surface p-6 shadow-lg"
        onSubmit={async (event) => {
          event.preventDefault();
          const value = name.trim();
          if (!value) return;
          try {
            await post(`/v1/workspaces/${ws}/folders`, { name: value });
            onCreated();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      >
        <h2 id="new-folder" className="text-lg font-bold">
          New folder
        </h2>
        <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
          Name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={`${field} text-sm`}
            // biome-ignore lint/a11y/noAutofocus: the dialog opens from an explicit click
            autoFocus
          />
        </label>
        {error ? <p className="text-[12.5px] text-red">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnOutline} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={btnDark}>
            Create folder
          </button>
        </div>
      </form>
    </div>
  );
}
