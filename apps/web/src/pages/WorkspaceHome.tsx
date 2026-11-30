import { AlertTriangle, FileText, MessageSquare, Search, Settings as SettingsIcon, Sparkles } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { type AgentToken, type Artifact, type AttentionItem, api, type Me, post, type Workspace } from "../api";
import { Link, navigate } from "../router";
import { Badge, timeAgo } from "../ui";

type Filter = "all" | "open" | "agent" | "public";

export function WorkspaceSidebar({ ws, me, active }: { ws: string; me: Me; active: "artifacts" | "settings" }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  useEffect(() => {
    api<{ workspace: Workspace }>(`/v1/workspaces/${ws}`).then((r) => setWorkspace(r.workspace));
    api<{ tokens: AgentToken[] }>(`/v1/workspaces/${ws}/tokens`)
      .then((r) => setTokens(r.tokens.filter((t) => !t.revokedAt)))
      .catch(() => setTokens([]));
  }, [ws]);
  const recent = tokens.filter((t) => t.lastUsedAt && Date.now() - t.lastUsedAt < 86_400_000);
  return (
    <aside className="sidebar">
      <label className="workspace-switcher">
        <span className="ws-mark">{(workspace?.name ?? ws).slice(0, 2).toUpperCase()}</span>
        <span className="ws-meta">
          <strong>{workspace?.name ?? ws}</strong>
          <span className="muted small">
            {workspace?.role} · {workspace?.members ?? "–"} members
          </span>
        </span>
        <select aria-label="Switch workspace" value={ws} onChange={(e) => navigate(`/w/${e.target.value}`)}>
          {me.workspaces.map((w) => (
            <option key={w.id} value={w.slug}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <nav className="side-nav">
        <Link href={`/w/${ws}`} className={active === "artifacts" ? "active" : ""}>
          <FileText size={18} /> Artifacts
        </Link>
        <Link href={`/w/${ws}?filter=open`}>
          <MessageSquare size={18} /> Open comments
        </Link>
        <Link href={`/w/${ws}?filter=agent`}>
          <Sparkles size={18} /> Agent activity
        </Link>
        <Link href={`/w/${ws}/settings`} className={active === "settings" ? "active" : ""}>
          <SettingsIcon size={18} /> Agents &amp; members
        </Link>
      </nav>
      <div className="agents-card">
        <strong>
          {recent.length} agent{recent.length === 1 ? "" : "s"} connected
        </strong>
        {recent.slice(0, 3).map((t) => (
          <span key={t.id} className="small">
            {t.name} · last used {timeAgo(t.lastUsedAt ?? 0)}
          </span>
        ))}
        <Link href={`/w/${ws}/settings`}>Manage tokens</Link>
      </div>
    </aside>
  );
}

export function WorkspaceHome({ ws, me }: { ws: string; me: Me; onWorkspacesChanged: () => void }) {
  const initial = (new URLSearchParams(window.location.search).get("filter") as Filter | null) ?? "all";
  const [filter, setFilter] = useState<Filter>(initial);
  const [query, setQuery] = useState("");
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  const [attention, setAttention] = useState<AttentionItem[]>([]);
  const [creating, setCreating] = useState(false);

  useEffect(() => setFilter(initial), [initial]);
  useEffect(() => {
    const timer = setTimeout(() => {
      const q = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
      api<{ artifacts: Artifact[] }>(`/v1/workspaces/${ws}/artifacts${q}`).then((r) => setArtifacts(r.artifacts));
    }, 150);
    return () => clearTimeout(timer);
  }, [ws, query]);
  useEffect(() => {
    api<{ items: AttentionItem[] }>(`/v1/workspaces/${ws}/attention`).then((r) => setAttention(r.items));
  }, [ws]);

  const visible = useMemo(
    () =>
      (artifacts ?? []).filter((a) =>
        filter === "open"
          ? a.openCommentCount > 0
          : filter === "agent"
            ? a.updatedByType === "agent"
            : filter === "public"
              ? a.isPublic
              : true,
      ),
    [artifacts, filter],
  );

  return (
    <div className="app-shell">
      <WorkspaceSidebar ws={ws} me={me} active="artifacts" />
      <main className="workspace-main">
        <header className="page-header">
          <div>
            <h1>Artifacts</h1>
            <p className="muted">Written by agents, reviewed by you. Open anything to read and comment.</p>
          </div>
          <div className="row">
            <label className="search">
              <Search size={16} aria-hidden="true" />
              <input
                placeholder="Search titles and content"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search titles and content"
              />
            </label>
            <button type="button" className="button primary" onClick={() => setCreating(true)}>
              New artifact
            </button>
          </div>
        </header>

        {attention.length > 0 ? (
          <section className="attention card">
            <h2>
              <span className="dot amber" /> Waiting on you · {attention.length}
            </h2>
            <div className="attention-grid">
              {attention.slice(0, 4).map((item) => (
                <Link key={item.threadId} className="attention-item" href={`/w/${ws}/a/${item.artifactSlug}`}>
                  {item.kind === "agent_question" ? (
                    <span className="avatar agent">
                      <Sparkles size={14} />
                    </span>
                  ) : (
                    <span className="avatar warn">
                      <AlertTriangle size={14} />
                    </span>
                  )}
                  <span>
                    <strong>
                      {item.kind === "agent_question" ? "Agent asked a question" : "1 comment orphaned"} ·{" "}
                      {item.artifactTitle}
                    </strong>
                    <span className="muted small clamp">
                      {item.kind === "agent_question"
                        ? `“${item.lastMessage}”`
                        : `“${item.quoteExact}” was removed without a resolution. Re-attach or close it.`}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ) : null}

        <div className="chips" role="tablist">
          {(
            [
              ["all", `All · ${artifacts?.length ?? 0}`],
              ["open", "Has open comments"],
              ["agent", "Last changed by an agent"],
              ["public", "Public"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="chip"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="card table-card">
          <table className="artifact-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Last change</th>
                <th>Seq</th>
                <th>Comments</th>
                <th>Mode</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((a) => (
                <tr key={a.id} onClick={() => navigate(`/w/${ws}/a/${a.slug}`)}>
                  <td>
                    <Link href={`/w/${ws}/a/${a.slug}`} className="title-link">
                      {a.title}
                    </Link>
                    {a.isPublic ? <Badge>Public</Badge> : null}
                  </td>
                  <td>
                    <span className={`dot ${a.updatedByType === "agent" ? "blue" : "amber"}`} />
                    <span className="stack">
                      <span>{a.updatedByName}</span>
                      <span className="muted small">{timeAgo(a.updatedAt)}</span>
                    </span>
                  </td>
                  <td className="mono">{a.headSeq}</td>
                  <td>
                    {a.openCommentCount > 0 ? (
                      <Badge tone="amber">{a.openCommentCount} open</Badge>
                    ) : (
                      <span className="muted">None open</span>
                    )}
                  </td>
                  <td>
                    {a.editMode === "live_yjs" ? (
                      <Badge tone="amber">Editing</Badge>
                    ) : (
                      <Badge>Read &amp; comment</Badge>
                    )}
                  </td>
                </tr>
              ))}
              {artifacts && visible.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted empty">
                    Nothing here yet. Ask an agent to publish with <code>artifact_create</code>.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </main>
      {creating ? <NewArtifactDialog ws={ws} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function NewArtifactDialog({ ws, onClose }: { ws: string; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const res = await post<{ artifact: Artifact }>(`/v1/workspaces/${ws}/artifacts`, {
        title: form.get("title"),
        contentMarkdown: form.get("content"),
      });
      navigate(`/w/${ws}/a/${res.artifact.slug}`);
    } catch (err) {
      setError(String(err));
    }
  }
  return (
    <div className="modal-backdrop">
      <form className="card modal" onSubmit={submit}>
        <h2>New artifact</h2>
        <label>
          Title
          <input name="title" required />
        </label>
        <label>
          Markdown
          <textarea name="content" rows={10} defaultValue={"# Untitled\n\n"} />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <div className="row end">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary">
            Create
          </button>
        </div>
      </form>
    </div>
  );
}
