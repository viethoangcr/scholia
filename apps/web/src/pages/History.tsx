import { Check, ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  type ArtifactResponse,
  api,
  artifactPath,
  type Me,
  post,
  type Revision,
  type RevisionPayload,
} from "../api";
import { MarkdownView } from "../reader/MarkdownView";
import { Link, navigate } from "../router";
import { AppRail, useShellInfo } from "../shell";
import { Badge, btnOutline, card, timeAgo } from "../ui";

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

const DIFF_TONE = {
  add: "bg-green-tint text-green-ink",
  del: "bg-red-soft text-red-ink",
  hunk: "bg-paper text-muted",
  ctx: "text-ink-2",
} as const;

export function History({ ws, id }: { ws: string; id: string }) {
  const path = artifactPath(ws, id);
  const info = useShellInfo(ws);
  const [me, setMe] = useState<Me | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [artifact, setArtifact] = useState<ArtifactResponse | null>(null);
  const [who, setWho] = useState<Who>("everyone");
  const [selected, setSelected] = useState<number | null>(() => {
    const raw = new URLSearchParams(window.location.search).get("seq");
    if (!raw) return null;
    const seq = Number(raw);
    return Number.isInteger(seq) ? seq : null;
  });
  const [payload, setPayload] = useState<RevisionPayload | null>(null);
  const [mode, setMode] = useState<"diff" | "rendered" | "snapshot">("diff");
  const payloadRequest = useRef(0);
  const listTicket = useRef(0);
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

  function pick(seq: number) {
    setSelected(seq);
    const url = new URL(window.location.href);
    url.searchParams.set("seq", String(seq));
    window.history.replaceState(null, "", url);
  }

  useEffect(() => {
    const ticket = ++listTicket.current;
    setRevisions([]);
    setPayload(null);
    setError(null);
    setSelected(() => {
      const raw = new URLSearchParams(window.location.search).get("seq");
      const seq = raw ? Number(raw) : null;
      return seq && Number.isInteger(seq) ? seq : null;
    });
    api<{ revisions: Revision[] }>(`${path}/revisions`)
      .then((r) => {
        if (ticket !== listTicket.current) return;
        setRevisions(r.revisions);
        setSelected((current) =>
          current && r.revisions.some((revision) => revision.seq === current) ? current : (r.revisions[0]?.seq ?? null),
        );
      })
      .catch((err: unknown) => {
        if (ticket === listTicket.current) setError(err instanceof ApiError ? err.code : String(err));
      });
    api<ArtifactResponse>(path)
      .then((r) => {
        if (ticket === listTicket.current) setArtifact(r);
      })
      .catch(() => undefined);
    api<Me>("/v1/me")
      .then((r) => {
        if (ticket === listTicket.current) setMe(r);
      })
      .catch(() => undefined);
  }, [path]);
  useEffect(() => {
    if (selected === null) return;
    const request = ++payloadRequest.current;
    setPayload(null);
    setError(null);
    api<{ revision: RevisionPayload }>(`${path}/revisions?seq=${selected}`)
      .then((r) => {
        if (request === payloadRequest.current) setPayload(r.revision);
      })
      .catch((err: unknown) => {
        if (request === payloadRequest.current) {
          setError(err instanceof ApiError ? err.code.replaceAll("_", " ") : String(err));
        }
      });
  }, [path, selected]);

  const visible = revisions.filter(
    (r) => who === "everyone" || (who === "agent" ? r.authorType === "agent" : r.authorType === "user"),
  );
  const lines = useMemo(() => (payload ? parseUnifiedDiff(payload.unifiedDiff) : []), [payload]);
  const stats = useMemo(() => {
    if (!payload) return { added: 0, removed: 0 };
    if (typeof payload.linesAdded === "number" && typeof payload.linesDeleted === "number") {
      return { added: payload.linesAdded, removed: payload.linesDeleted };
    }
    return diffStats(payload.unifiedDiff);
  }, [payload]);
  const resolved = (artifact?.comments ?? []).filter((t) => payload?.resolvedThreadIds.includes(t.id));
  const agentCount = revisions.filter((r) => r.authorType === "agent").length;
  const total = Math.max(1, stats.added + stats.removed);

  return (
    <div className="flex min-h-screen bg-paper">
      {me ? <AppRail ws={ws} me={me} active="documents" info={info} /> : null}
      <div className="flex min-w-0 flex-1 flex-col max-lg:pb-[60px]">
        <header className="flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-5 py-2.5">
          <Link
            href={`/w/${ws}/a/${id}`}
            className="flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-ink hover:bg-paper hover:text-ink hover:no-underline"
          >
            <ChevronLeft size={16} /> Back to reader
          </Link>
          <h1 className="min-w-0 flex-1 basis-[300px] truncate text-[15px] font-semibold">
            History · {artifact?.artifact.title ?? ""}
          </h1>
          <span className="text-[13px] text-muted">
            {revisions.length} revisions · {agentCount} by agents
          </span>
        </header>

        <div className="mx-auto flex w-full max-w-[1160px] flex-wrap items-start gap-6 px-5 pb-12 pt-6">
          <section
            aria-label="Revisions"
            className="flex min-w-0 max-w-[400px] flex-[1_1_340px] flex-col gap-2 sm:min-w-[300px]"
          >
            <fieldset aria-label="Filter by author" className="mb-1 flex min-w-0 gap-1 rounded-[10px] bg-paper-3 p-1">
              {(["everyone", "agent", "user"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={who === key}
                  onClick={() => setWho(key)}
                  className={`min-h-9 flex-1 rounded-[7px] border-0 text-[13px] font-medium ${
                    who === key ? "bg-surface text-ink shadow-sm" : "text-ink-2"
                  }`}
                >
                  {key === "everyone" ? "Everyone" : key === "agent" ? "Agents" : "People"}
                </button>
              ))}
            </fieldset>
            <ol className="flex list-none flex-col gap-2 p-0">
              {visible.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    aria-pressed={r.seq === selected}
                    onClick={() => pick(r.seq)}
                    className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-[10px] border bg-surface px-3.5 py-3 text-left ${
                      r.seq === selected ? "border-ink ring-1 ring-ink" : "border-line hover:border-field-strong"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-xs text-ink-2">v{r.seq}</span>
                      <Badge tone={r.authorType === "agent" ? "blue" : r.authorType === "user" ? "amber" : "neutral"}>
                        {r.authorType === "agent" ? "Agent" : r.authorType === "user" ? "Person" : "System"}
                      </Badge>
                      <span className="ml-auto text-xs text-muted">{timeAgo(r.createdAt)}</span>
                    </span>
                    <span className="text-sm font-semibold leading-[1.4]">
                      {r.label ?? (r.seq === 1 ? "Created" : "Update")}
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                      <span>{r.authorName}</span>
                      <span className="font-semibold text-green">+{r.linesAdded ?? 0}</span>
                      <span className="font-semibold text-red">−{r.linesDeleted ?? 0}</span>
                      {r.resolvedThreadIds.length ? <span>· resolved {r.resolvedThreadIds.length}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </section>

          <section aria-label="Changes" className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
            {payload ? (
              <>
                <div className={`${card} flex flex-wrap items-start justify-between gap-4 p-5`}>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <span className="font-mono text-xs text-muted">
                      v{payload.parentSeq} → v{payload.seq} · {timeAgo(payload.createdAt)}
                      {payload.storageTier === "r2" ? " · archived in R2" : ""}
                    </span>
                    <h2 className="text-xl tracking-[-0.01em]">{payload.label ?? "Update"}</h2>
                    <span className="text-[13px] text-ink-2">
                      by {payload.authorName}
                      {payload.authorType === "agent" ? " via artifact_patch (MCP)" : ""} ·{" "}
                      <span className="font-semibold text-green">+{stats.added}</span>{" "}
                      <span className="font-semibold text-red">−{stats.removed}</span>
                    </span>
                    <span className="mt-1 flex h-1 max-w-[220px] gap-[3px]" aria-hidden="true">
                      <span
                        className="rounded-sm bg-[#59A77A]"
                        style={{ flex: Math.max(1, Math.round((stats.added / total) * 12)) }}
                      />
                      <span
                        className="rounded-sm bg-[#E0806F]"
                        style={{ flex: Math.max(1, Math.round((stats.removed / total) * 12)) }}
                      />
                      <span className="rounded-sm bg-line-soft" style={{ flex: 12 }} />
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={btnOutline} onClick={() => setMode("snapshot")}>
                      View this version
                    </button>
                    {headSeq && payload.seq < headSeq ? (
                      <button
                        type="button"
                        className={btnOutline}
                        disabled={restoring || !payload || payload.seq !== selected}
                        onClick={() => void restore(payload.seq)}
                      >
                        {restoring ? "Restoring…" : `Restore as v${headSeq + 1}`}
                      </button>
                    ) : null}
                  </div>
                  {error ? <p className="w-full text-[13px] text-red">{error}</p> : null}
                </div>

                {resolved.length ? (
                  <section className="flex flex-col gap-3 rounded-xl border border-[var(--color-callout-tip-border)] bg-surface p-4">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-green-ink">
                      <Check size={16} /> Resolved in this patch
                    </h3>
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-2.5">
                      {resolved.map((t) => {
                        const asked = t.messages[0];
                        const answer = t.messages.find((m) => m.authorType === "agent");
                        return (
                          <div
                            key={t.id}
                            className="flex flex-col gap-1.5 rounded-[10px] bg-[var(--color-callout-tip-bg)] p-3 text-[13px] leading-normal"
                          >
                            <span className="text-muted">{asked?.authorName} asked</span>
                            <p>“{asked?.bodyMarkdown}”</p>
                            {answer ? (
                              <p className="text-indigo-ink">
                                <strong>Agent:</strong> {answer.bodyMarkdown}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                <section className={`${card} overflow-hidden`}>
                  <div className="flex flex-wrap items-center gap-2 border-b border-line bg-pane px-3.5 py-2.5">
                    <span className="flex-1 font-mono text-xs text-ink-2">v{payload.seq}.md</span>
                    <fieldset aria-label="Diff view" className="flex min-w-0 gap-0.5 rounded-lg bg-paper-3 p-[3px]">
                      <button
                        type="button"
                        aria-pressed={mode === "diff"}
                        onClick={() => setMode("diff")}
                        className={`min-h-8 rounded-md border-0 px-2.5 text-xs font-medium ${
                          mode === "diff" ? "bg-surface text-ink shadow-sm" : "text-ink-2"
                        }`}
                      >
                        Unified diff
                      </button>
                      <button
                        type="button"
                        aria-pressed={mode === "rendered"}
                        onClick={() => setMode("rendered")}
                        className={`min-h-8 rounded-md border-0 px-2.5 text-xs font-medium ${
                          mode === "rendered" ? "bg-surface text-ink shadow-sm" : "text-ink-2"
                        }`}
                      >
                        Rendered
                      </button>
                      {mode === "snapshot" ? (
                        <button
                          type="button"
                          className="min-h-8 rounded-md border-0 bg-surface px-2.5 text-xs font-medium text-ink shadow-sm"
                          onClick={() => setMode("diff")}
                        >
                          Back to changes
                        </button>
                      ) : null}
                    </fieldset>
                  </div>
                  {mode === "diff" ? (
                    <div className="overflow-x-auto">
                      <pre className="min-w-[560px] py-2 font-mono text-[13px] leading-[1.7]">
                        {lines.map((line, i) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional
                          <span key={i} className={`flex gap-2 px-3.5 ${DIFF_TONE[line.kind]}`}>
                            <span className="w-8 flex-none text-right text-faint">
                              {line.kind === "del" ? line.oldNo : (line.newNo ?? "")}
                            </span>
                            <span className="w-4 flex-none text-center">
                              {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                            </span>
                            <span className="min-w-0 whitespace-pre-wrap">{line.text || " "}</span>
                          </span>
                        ))}
                      </pre>
                    </div>
                  ) : mode === "rendered" ? (
                    <RenderedDiff lines={lines} />
                  ) : (
                    <div className="px-6 py-5 text-[16px] leading-[1.7]">
                      <p className="mb-4 text-[12.5px] text-muted">
                        Showing v{payload.seq} as published — this is the clean snapshot, not a diff.
                      </p>
                      <MarkdownView source={payload.markdownSnapshot} highlights={[]} />
                    </div>
                  )}
                </section>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-sm text-muted">
                <span>{error ? `Could not load this revision: ${error}` : "Select a revision"}</span>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** Board 03 "Rendered": changed Markdown is rendered as prose, with the before/after of each hunk. */
function RenderedDiff({ lines }: { lines: DiffLine[] }) {
  type Run = { kind: DiffLine["kind"]; lines: string[] };
  const hunks: Run[][] = [];
  let runs: Run[] = [];
  for (const line of lines) {
    if (line.kind === "hunk") {
      if (runs.length) hunks.push(runs);
      runs = [];
      continue;
    }
    const last = runs.at(-1);
    if (last && last.kind === line.kind) last.lines.push(line.text);
    else runs.push({ kind: line.kind, lines: [line.text] });
  }
  if (runs.length) hunks.push(runs);

  /** Tables and fenced code only render when their surrounding structure is present. */
  const structural = (hunk: Run[]) => hunk.some((run) => run.lines.some((line) => /^\s*(\||```| {4})/.test(line)));

  return (
    <div className="flex flex-col gap-5 px-6 py-5 text-[16px] leading-[1.7]">
      {hunks.map((hunk, index) => {
        // A hunk without context would be meaningless on its own; the before/after carries it.
        const before = hunk
          .filter((run) => run.kind !== "add")
          .flatMap((run) => run.lines)
          .join("\n");
        const after = hunk
          .filter((run) => run.kind !== "del")
          .flatMap((run) => run.lines)
          .join("\n");
        const changed = hunk.some((run) => run.kind !== "ctx");
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: hunks are positional
          <div key={index} className="flex flex-col gap-3 [&_.markdown-body>*:first-child]:mt-0">
            {!changed ? (
              <MarkdownView source={before} highlights={[]} />
            ) : structural(hunk) ? (
              <>
                {before.trim() ? (
                  <del className="block rounded-lg border border-red-soft bg-red-soft/40 px-3 py-2 [&_.markdown-body]:text-red-ink">
                    <MarkdownView source={before} highlights={[]} />
                  </del>
                ) : null}
                {after.trim() ? (
                  <ins className="block rounded-lg border border-green/30 bg-green-tint/50 px-3 py-2 no-underline [&_.markdown-body]:text-green-ink">
                    <MarkdownView source={after} highlights={[]} />
                  </ins>
                ) : null}
              </>
            ) : (
              hunk.map((run, runIndex) =>
                run.kind === "ctx" ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional
                  <MarkdownView key={runIndex} source={run.lines.join("\n")} highlights={[]} />
                ) : run.kind === "del" ? (
                  <del
                    // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional
                    key={runIndex}
                    className="block rounded-lg border border-red-soft bg-red-soft/40 px-3 py-2 [&_.markdown-body]:text-red-ink"
                  >
                    <MarkdownView source={run.lines.join("\n")} highlights={[]} />
                  </del>
                ) : (
                  <ins
                    // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional
                    key={runIndex}
                    className="block rounded-lg border border-green/30 bg-green-tint/50 px-3 py-2 no-underline [&_.markdown-body]:text-green-ink"
                  >
                    <MarkdownView source={run.lines.join("\n")} highlights={[]} />
                  </ins>
                ),
              )
            )}
          </div>
        );
      })}
      {hunks.length === 0 ? <p className="text-sm text-muted">No textual changes in this revision.</p> : null}
    </div>
  );
}
