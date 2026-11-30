import { Check, ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ApiError, type ArtifactResponse, api, artifactPath, post, type Revision, type RevisionPayload } from "../api";
import { MarkdownView } from "../reader/MarkdownView";
import { Link, navigate } from "../router";
import { Badge, timeAgo } from "../ui";

type Who = "everyone" | "agent" | "user";

interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** Parses a unified diff into numbered lines for display. */
export function parseUnifiedDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("===") || line.startsWith("---") || line.startsWith("+++") || line.startsWith("Index:"))
      continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      out.push({ kind: "hunk", text: line });
    } else if (line.startsWith("+")) {
      out.push({ kind: "add", text: line.slice(1), newNo: newNo++ });
    } else if (line.startsWith("-")) {
      out.push({ kind: "del", text: line.slice(1), oldNo: oldNo++ });
    } else if (line.startsWith(" ")) {
      out.push({ kind: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return out;
}

export function diffStats(diff: string): { added: number; removed: number } {
  const lines = parseUnifiedDiff(diff);
  return { added: lines.filter((l) => l.kind === "add").length, removed: lines.filter((l) => l.kind === "del").length };
}

export function History({ ws, id }: { ws: string; id: string }) {
  const path = artifactPath(ws, id);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [artifact, setArtifact] = useState<ArtifactResponse | null>(null);
  const [who, setWho] = useState<Who>("everyone");
  const [selected, setSelected] = useState<number | null>(null);
  const [payload, setPayload] = useState<RevisionPayload | null>(null);
  const [view, setView] = useState<"diff" | "rendered">("diff");
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headSeq = artifact?.artifact.headSeq;

  async function restore(seq: number) {
    setRestoring(true);
    setError(null);
    try {
      await post(`${path}/revisions/${seq}/restore`, {});
      navigate(`/w/${ws}/a/${id}`);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "edit_in_progress"
          ? "Finish the manual edit session first."
          : String(err),
      );
      setRestoring(false);
    }
  }

  useEffect(() => {
    api<{ revisions: Revision[] }>(`${path}/revisions`).then((r) => {
      setRevisions(r.revisions);
      setSelected((s) => s ?? r.revisions[0]?.seq ?? null);
    });
    api<ArtifactResponse>(path).then(setArtifact);
  }, [path]);
  useEffect(() => {
    if (selected === null) return;
    api<{ revision: RevisionPayload }>(`${path}/revisions?seq=${selected}`).then((r) => setPayload(r.revision));
  }, [path, selected]);

  const visible = revisions.filter(
    (r) => who === "everyone" || (who === "agent" ? r.authorType === "agent" : r.authorType !== "agent"),
  );
  const lines = useMemo(() => (payload ? parseUnifiedDiff(payload.unifiedDiff) : []), [payload]);
  const resolved = (artifact?.comments ?? []).filter((t) => payload?.resolvedThreadIds.includes(t.id));
  const agentCount = revisions.filter((r) => r.authorType === "agent").length;

  return (
    <div className="history">
      <header className="topbar">
        <Link href={`/w/${ws}/a/${id}`} className="button ghost">
          <ChevronLeft size={16} /> Back to reader
        </Link>
        <h1 className="topbar-title">History · {artifact?.artifact.title ?? ""}</h1>
        <span className="muted small">
          {revisions.length} revisions · {agentCount} by agents
        </span>
      </header>
      <div className="history-body">
        <div className="revision-list">
          <div className="segmented">
            {(["everyone", "agent", "user"] as const).map((key) => (
              <button key={key} type="button" aria-pressed={who === key} onClick={() => setWho(key)}>
                {key === "everyone" ? "Everyone" : key === "agent" ? "Agents" : "People"}
              </button>
            ))}
          </div>
          {visible.map((r) => (
            <button
              key={r.id}
              type="button"
              className={`card revision ${r.seq === selected ? "selected" : ""}`}
              onClick={() => setSelected(r.seq)}
            >
              <span className="row between">
                <span>
                  <span className="mono small">seq {r.seq}</span>{" "}
                  <Badge tone={r.authorType === "agent" ? "blue" : r.authorType === "user" ? "amber" : "neutral"}>
                    {r.authorType === "agent" ? "Agent" : r.authorType === "user" ? "Person" : "System"}
                  </Badge>
                </span>
                <span className="muted small">{timeAgo(r.createdAt)}</span>
              </span>
              <strong>{r.label ?? (r.seq === 1 ? "Created" : "Update")}</strong>
              <span className="muted small">
                {r.authorName}
                {r.resolvedThreadIds.length ? ` · resolved ${r.resolvedThreadIds.length}` : ""}
              </span>
            </button>
          ))}
        </div>
        {payload ? (
          <div className="revision-detail">
            <section className="card">
              <div className="row between wrap">
                <div className="mono small muted">
                  seq {payload.parentSeq} → {payload.seq} · {timeAgo(payload.createdAt)}
                  {payload.storageTier === "r2" ? " · archived in R2" : ""}
                </div>
                <div className="row">
                  <button type="button" className="button" onClick={() => setView("rendered")}>
                    View this version
                  </button>
                  {headSeq && payload.seq < headSeq ? (
                    <button
                      type="button"
                      className="button"
                      disabled={restoring}
                      onClick={() => void restore(payload.seq)}
                    >
                      {restoring ? "Restoring…" : `Restore as seq ${headSeq + 1}`}
                    </button>
                  ) : null}
                </div>
              </div>
              {error ? <p className="error small">{error}</p> : null}
              <h2>{payload.label ?? "Update"}</h2>
              <p className="muted small">
                by {payload.authorName}
                {payload.authorType === "agent" ? " via artifact_patch (MCP)" : ""} · +
                {diffStats(payload.unifiedDiff).added} −{diffStats(payload.unifiedDiff).removed}
              </p>
            </section>
            {resolved.length ? (
              <section className="card resolved-panel">
                <h3>
                  <Check size={16} /> Resolved in this patch
                </h3>
                <div className="resolved-grid">
                  {resolved.map((t) => {
                    const asked = t.messages[0];
                    const answer = t.messages.find((m) => m.authorType === "agent");
                    return (
                      <div key={t.id} className="resolved-item">
                        <span className="muted small">{asked?.authorName} asked</span>
                        <p>“{asked?.bodyMarkdown}”</p>
                        {answer ? (
                          <p className="agent-answer">
                            <strong>Agent:</strong> {answer.bodyMarkdown}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}
            <section className="card diff-card">
              <div className="row between diff-head">
                <span className="mono small">seq-{payload.seq}.md</span>
                <div className="segmented small">
                  <button type="button" aria-pressed={view === "diff"} onClick={() => setView("diff")}>
                    Unified diff
                  </button>
                  <button type="button" aria-pressed={view === "rendered"} onClick={() => setView("rendered")}>
                    Rendered
                  </button>
                </div>
              </div>
              {view === "diff" ? (
                <pre className="diff">
                  {lines.map((line, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional
                    <span key={i} className={`diff-line ${line.kind}`}>
                      <span className="line-no">{line.kind === "del" ? line.oldNo : (line.newNo ?? "")}</span>
                      <span className="sign">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
                      <span>{line.text || " "}</span>
                    </span>
                  ))}
                </pre>
              ) : (
                <div className="rendered">
                  <MarkdownView source={payload.markdownSnapshot} highlights={[]} />
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="muted center">Select a revision</div>
        )}
      </div>
    </div>
  );
}
