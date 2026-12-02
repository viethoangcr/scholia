import { Bold, Code, Heading, Image, Italic, Pencil, Sparkles, Table } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type ArtifactResponse, api, artifactPath, type Me, post, uploadImage, wsUrl } from "../api";
import type { CollaborativeEditor, EditorCommand } from "../editor/cm6-live-preview";
import { useLiveEvents } from "../reader/live";
import { navigate } from "../router";
import { Avatar } from "../ui";

/**
 * Opt-in manual edit mode shell. CodeMirror 6 + Yjs arrive via dynamic import() only when this page mounts,
 * i.e. after a human explicitly clicked "Edit".
 */
export function EditSession({ ws, id, me }: { ws: string; id: string; me: Me }) {
  const path = artifactPath(ws, id);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<CollaborativeEditor | null>(null);
  const [data, setData] = useState<ArtifactResponse | null>(null);
  const [status, setStatus] = useState<"loading" | "connecting" | "synced" | "closed">("loading");
  const [editors, setEditors] = useState<string[]>([me.user.displayName]);
  const [merged, setMerged] = useState<{ actorName: string; label: string | null; heading: string | null }[]>([]);
  const [finishing, setFinishing] = useState(false);
  const [inTable, setInTable] = useState(false);
  const loaded = data !== null;

  useEffect(() => {
    api<ArtifactResponse>(path).then(setData);
  }, [path]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount once per artifact after the first load, not on refetch
  useEffect(() => {
    if (!loaded || !data) return;
    let cancelled = false;
    // Ensure the session is live (idempotent), then lazy-load the editor bundle.
    post(`${path}/edit-mode`, { mode: "live_yjs" })
      .then(() => import("../editor/cm6-live-preview"))
      .then(({ mountCollaborativeEditor }) => {
        if (cancelled || !host.current) return;
        editor.current = mountCollaborativeEditor({
          parent: host.current,
          url: wsUrl(`${path}/ws?mode=yjs`),
          userName: me.user.displayName,
          uploadImage: (file) => uploadImage(ws, id, file),
          baseMarkdown: data.contentMarkdown,
          anchors: data.comments
            .filter((t) => t.status === "open" && t.startOffsetUtf16 !== null && t.endOffsetUtf16 !== null)
            .map((t) => ({
              id: t.id,
              start: t.startOffsetUtf16 ?? 0,
              end: t.endOffsetUtf16 ?? 0,
              quote: t.quoteExact ?? "",
            })),
          onTableContext: setInTable,
          onStatus: (s, reason) => {
            setStatus(s);
            if (s === "closed" && reason === "edit_session_closed") navigate(`/w/${ws}/a/${id}`);
          },
          onEvent: (event) => {
            if (event.type === "session_agent_merged") {
              setMerged((m) => [
                ...m,
                {
                  actorName: String(event.payload.actorName),
                  label: (event.payload.summaryLabel as string | null) ?? null,
                  heading: (event.payload.heading as string | null) ?? null,
                },
              ]);
            }
          },
        });
      })
      .catch(() => setStatus("closed"));
    return () => {
      cancelled = true;
      editor.current?.destroy();
      editor.current = null;
    };
  }, [path, ws, id, me.user.displayName, loaded]);

  useLiveEvents(`${path}/ws`, (event) => {
    if (event.type === "presence") {
      const names = (event.payload.editors as string[] | undefined) ?? [];
      if (names.length) setEditors(names);
    }
  });

  async function done() {
    setFinishing(true);
    editor.current?.provider.flush();
    // Give the last batched update a moment to reach the coordinator before flushing to D1.
    await new Promise((r) => setTimeout(r, 150));
    await post(`${path}/edit-mode`, { mode: "readonly_comment" });
    navigate(`/w/${ws}/a/${id}`);
  }

  const tools: [EditorCommand, typeof Heading, string][] = [
    ["heading", Heading, "Heading"],
    ["bold", Bold, "Bold"],
    ["italic", Italic, "Italic"],
    ["code", Code, "Inline code"],
    ["table", Table, "Table"],
    ["image", Image, "Upload image"],
  ];
  const headSeq = data?.artifact.headSeq ?? 0;
  const lastMerge = merged.at(-1);

  return (
    <div className="edit-session">
      <header className="topbar editing">
        <span className="editing-pill">
          <Pencil size={14} /> Editing manually
        </span>
        <h1 className="topbar-title">{data?.artifact.title ?? ""}</h1>
        <span className="muted small">
          {status === "synced" ? "Saved live" : status === "closed" ? "Disconnected" : "Connecting…"} · becomes{" "}
          <span className="mono">seq {headSeq + 1}</span> when everyone finishes
        </span>
        <span className="avatars">
          {editors.map((name) => (
            <Avatar key={name} name={name} />
          ))}
        </span>
        <button type="button" className="button dark" disabled={finishing} onClick={() => void done()}>
          {finishing ? "Saving…" : "Done editing"}
        </button>
      </header>
      <div className="editor-toolbar">
        {tools.map(([command, Icon, label]) => (
          <button
            key={command}
            type="button"
            className="icon-button"
            aria-label={label}
            title={label}
            onClick={() => editor.current?.run(command)}
          >
            <Icon size={16} />
          </button>
        ))}
        {inTable ? (
          <span className="table-tools">
            <button type="button" className="button small-button" onClick={() => editor.current?.run("table-row")}>
              + Row
            </button>
            <button type="button" className="button small-button" onClick={() => editor.current?.run("table-column")}>
              + Column
            </button>
            <button type="button" className="button small-button" onClick={() => editor.current?.run("table-format")}>
              Format table
            </button>
            <span className="muted small">Tab moves between cells</span>
          </span>
        ) : null}
        <span className="muted small push-right">
          Type <kbd>/</kbd> for blocks · ⌘Z undoes only your changes
        </span>
      </div>
      <div className="edit-body">
        <div className="card editor-card">
          {lastMerge ? (
            <div className="merge-banner">
              <Sparkles size={16} />
              <span>
                {lastMerge.actorName} patched{" "}
                {lastMerge.heading ? <strong>§ {lastMerge.heading.replace(/^#+\s*/, "")}</strong> : "the document"}{" "}
                while you were editing. It was merged into this session — nothing of yours was overwritten.
              </span>
            </div>
          ) : null}
          <div ref={host} className="cm-host" data-testid="cm-host">
            {status === "loading" ? <p className="muted">Loading editor…</p> : null}
          </div>
        </div>
        <aside className="session-panel">
          <section className="card">
            <h2>This session</h2>
            <dl className="kv">
              <dt>Started from</dt>
              <dd className="mono">seq {headSeq}</dd>
              <dt>Editors</dt>
              <dd>{editors.join(", ")}</dd>
              <dt>Agent patches merged</dt>
              <dd>{merged.length}</dd>
            </dl>
            <p className="note small">
              Readers keep seeing seq {headSeq} until you finish. If everyone leaves, the session finishes on its own
              after 60 seconds.
            </p>
          </section>
          <section className="card">
            <h2>Comments stay attached</h2>
            <ul className="plain-list small">
              {(data?.comments ?? [])
                .filter((t) => t.status === "open")
                .map((t) => (
                  <li key={t.id}>
                    <span className="dot amber" /> <strong>{t.createdByName}</strong> · §{" "}
                    {t.sectionHeading?.replace(/^#+\s*/, "") ?? "Document"} — follows the text as you type
                  </li>
                ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
