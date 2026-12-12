import {
  Check,
  Code,
  GripVertical,
  Heading2,
  Image as ImageIcon,
  Info,
  Link as LinkIcon,
  List,
  ListChecks,
  MessageSquare,
  Plus,
  Sigma,
  Sparkles,
  Strikethrough,
  Table,
  Workflow,
  X,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type ArtifactResponse, api, artifactPath, type Me, post, uploadImage, wsUrl } from "../api";
import type { CollaborativeEditor, EditorCommand, HoverBlock, MentionOption } from "../editor/cm6-markdown";
import { type LiveEvent, useLiveEvents } from "../reader/live";
import { MarkdownView } from "../reader/MarkdownView";
import { navigate } from "../router";
import { AppRail, useShellInfo } from "../shell";
import { Avatar, btnDark, btnOutline, field, timeAgo } from "../ui";

type Status = "loading" | "connecting" | "synced" | "closed";

interface SessionEvent {
  id: string;
  label: string;
  at: number;
  tone: "orange" | "green" | "indigo";
}

interface InsertBlock {
  name: string;
  hint: string;
  insert?: string;
  command?: EditorCommand;
  Icon: typeof Heading2;
}

const BLOCKS: InsertBlock[] = [
  { name: "Heading", hint: "Section title", insert: "## ", Icon: Heading2 },
  { name: "Checklist", hint: "Tasks with owners", insert: "- [ ] ", Icon: ListChecks },
  { name: "Table", hint: "Rows and columns", insert: "| Column | Column |\n| --- | --- |\n|  |  |\n", Icon: Table },
  { name: "Code", hint: "Syntax highlighted", insert: "```ts\n\n```\n", Icon: Code },
  {
    name: "Diagram",
    hint: "Mermaid flow or sequence",
    insert: "```mermaid\nflowchart LR\n  A --> B\n```\n",
    Icon: Workflow,
  },
  { name: "Callout", hint: "Note, tip, warning", insert: "> [!NOTE] Title\n> ", Icon: Info },
  { name: "Math", hint: "KaTeX equation", insert: "$$\n\n$$\n", Icon: Sigma },
  { name: "Image", hint: "Upload to R2", command: "image", Icon: ImageIcon },
];

const toolbarButton =
  "flex h-[34px] min-w-[34px] items-center justify-center gap-1.5 rounded-lg border-0 bg-transparent px-2.5 text-[13px] font-medium hover:bg-paper-2 aria-pressed:bg-paper-2";

/**
 * Board 04: opt-in manual edit shell. CodeMirror 6 + Yjs arrive via dynamic import() only when this page mounts,
 * i.e. after a human explicitly clicked "Edit" (spec §5.2).
 */
export function EditSession({ ws, id, me }: { ws: string; id: string; me: Me }) {
  const path = artifactPath(ws, id);
  const info = useShellInfo(ws);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<CollaborativeEditor | null>(null);
  const [data, setData] = useState<ArtifactResponse | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [editors, setEditors] = useState<string[]>([me.user.displayName]);
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [merged, setMerged] = useState<{ actorName: string; label: string | null; heading: string | null }[]>([]);
  const [finishing, setFinishing] = useState(false);
  const [inTable, setInTable] = useState(false);
  const [hover, setHover] = useState<HoverBlock | null>(null);
  const [menu, setMenu] = useState<{
    query: string;
    lineFrom: number;
    top: number;
    left: number;
    pinned: boolean;
  } | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);
  const [draft, setDraft] = useState<{ quote: string; askAgent: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mentions, setMentions] = useState<MentionOption[]>([]);
  const [mentionsReady, setMentionsReady] = useState(false);
  const [view, setView] = useState<"write" | "split" | "preview">("write");
  const [liveMarkdown, setLiveMarkdown] = useState("");
  const loaded = data !== null;
  const pathRef = useRef(path);
  pathRef.current = path;

  // A new route means a new document: drop every piece of per-document state and ignore late responses.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the route points at another document
  useEffect(() => {
    setData(null);
    setStatus("loading");
    setMerged([]);
    setEvents([]);
    setMenu(null);
    setDraft(null);
    setHover(null);
    setInTable(false);
    setNotice(null);
    setView("write");
    setLiveMarkdown("");
    setEditors([me.user.displayName]);
    api<ArtifactResponse>(path).then((next) => {
      if (pathRef.current === path) {
        setData(next);
        setLiveMarkdown(next.contentMarkdown);
      }
    });
  }, [path, id]);

  // Mention autocomplete needs people and agents; both are stateless D1 reads.
  useEffect(() => {
    Promise.all([
      api<{ members: { displayName: string; role: string }[] }>(`/v1/workspaces/${ws}/members`).catch(() => null),
      api<{ tokens: { name: string; role: string; revokedAt: number | null }[] }>(`/v1/workspaces/${ws}/tokens`).catch(
        () => null,
      ),
    ])
      .then(([members, tokens]) => {
        setMentions([
          ...(tokens?.tokens.filter((t) => !t.revokedAt).map((t) => ({ label: t.name, detail: `agent · ${t.role}` })) ??
            []),
          ...(members?.members.map((m) => ({ label: m.displayName, detail: `person · ${m.role}` })) ?? []),
        ]);
      })
      .finally(() => setMentionsReady(true));
  }, [ws]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2200);
    return () => clearTimeout(timer);
  }, [notice]);

  const pushEvent = useCallback((label: string, tone: SessionEvent["tone"]) => {
    setEvents((list) => [
      ...list,
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, label, at: Date.now(), tone },
    ]);
  }, []);

  const handleSlash = useCallback((state: { query: string; lineFrom: number } | null) => {
    if (!state) {
      setMenu((current) => (current?.pinned ? current : null));
      return;
    }
    const coords = editor.current?.view.coordsAtPos(state.lineFrom);
    const left = Math.min(Math.max(12, (coords?.left ?? 220) - 8), Math.max(12, window.innerWidth - 444));
    const top = Math.min((coords?.bottom ?? 160) + 8, Math.max(80, window.innerHeight - 440));
    setMenu((current) =>
      current?.pinned ? current : { query: state.query, lineFrom: state.lineFrom, top, left, pinned: false },
    );
  }, []);

  const handleHover = useCallback((block: HoverBlock | null) => {
    setHover((current) => {
      if (!block) return current === null ? current : null;
      if (current && current.from === block.from && Math.abs(current.top - block.top) < 1) return current;
      return block;
    });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount once per artifact after the first load, not on refetch
  useEffect(() => {
    if (!loaded || !data || !mentionsReady) return;
    let cancelled = false;
    // Ensure the session is live (idempotent), then lazy-load the editor bundle.
    post(`${path}/edit-mode`, { mode: "live_yjs" })
      .then(() => import("../editor/cm6-markdown"))
      .then(({ mountCollaborativeEditor }) => {
        if (cancelled || !host.current) return;
        setEvents([{ id: "start", label: "You started editing", at: Date.now(), tone: "orange" }]);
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
          mentions,
          onTableContext: setInTable,
          onSlash: handleSlash,
          onHoverBlock: handleHover,
          onNotice: setNotice,
          onDocChange: setLiveMarkdown,
          onStatus: (next, reason) => {
            setStatus(next);
            if (next === "closed" && reason === "edit_session_closed") navigate(`/w/${ws}/a/${id}`);
          },
          onEvent: (event) => {
            if (event.type === "session_agent_merged") {
              const payload = {
                actorName: String(event.payload.actorName),
                label: (event.payload.summaryLabel as string | null) ?? null,
                heading: (event.payload.heading as string | null) ?? null,
              };
              setMerged((list) => [...list, payload]);
              pushEvent("Agent patch merged into session", "indigo");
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
  }, [path, ws, id, me.user.displayName, loaded, mentionsReady]);

  useLiveEvents(`${path}/ws`, (event: LiveEvent) => {
    if (event.type === "presence") {
      const names = (event.payload.editors as string[] | undefined) ?? [];
      if (names.length) setEditors(names);
    } else if (event.type === "session_joined") {
      const name = String(event.payload.actorName ?? "Someone");
      setEditors((list) => (list.includes(name) ? list : [...list, name]));
      pushEvent(`${name} joined`, "green");
    } else if (event.type === "session_left") {
      const name = String(event.payload.actorName ?? "Someone");
      setEditors((list) => list.filter((editorName) => editorName !== name));
      pushEvent(`${name} left`, "orange");
    }
  });

  useEffect(() => {
    if (view !== "preview") editor.current?.view.requestMeasure();
  }, [view]);

  async function done() {
    setFinishing(true);
    editor.current?.provider.flush();
    // Give the last batched update a moment to reach the coordinator before flushing to D1.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await post(`${path}/edit-mode`, { mode: "readonly_comment" });
    navigate(`/w/${ws}/a/${id}`);
  }

  const query = menu?.query.toLowerCase() ?? "";
  const filtered = useMemo(() => BLOCKS.filter((block) => block.name.toLowerCase().startsWith(query)), [query]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the highlight whenever the query or block changes
  useEffect(() => {
    setMenuIndex(0);
  }, [query, menu?.lineFrom]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: closeMenu/insertBlock read current editor state on each keypress
  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setMenuIndex((index) => (filtered.length ? (index + delta + filtered.length) % filtered.length : 0));
      } else if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const block = filtered[menuIndex];
        if (block) insertBlock(block);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [menu, filtered, menuIndex]);

  function closeMenu() {
    setMenu(null);
  }

  function insertBlock(block: InsertBlock) {
    const instance = editor.current;
    if (!instance) return;
    if (!menu?.pinned) instance.removeSlashTrigger();
    if (block.command) instance.run(block.command);
    else if (block.insert) instance.insert(block.insert);
    setMenu(null);
  }

  function openHandleMenu(block: HoverBlock) {
    const instance = editor.current;
    if (!instance) return;
    instance.view.dispatch({ selection: { anchor: block.from } });
    setMenu({
      query: "",
      lineFrom: block.from,
      top: Math.min(block.top + 30, Math.max(80, window.innerHeight - 440)),
      left: Math.min(Math.max(12, block.left - 16), Math.max(12, window.innerWidth - 444)),
      pinned: true,
    });
  }

  function startComment(askAgent: boolean) {
    const selected = editor.current?.getSelection();
    if (!selected) {
      setNotice("Select text in the document first");
      return;
    }
    setDraft({ quote: selected.quote, askAgent });
  }

  async function submitComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !data) return;
    const form = new FormData(event.currentTarget);
    const body = String(form.get("body") ?? "").trim();
    if (!body) return;
    // The live Y.Text can be ahead of the canonical head, so a unique quote in D1 is not enough:
    // it must also be unique in the draft the person selected.
    const live = editor.current?.view.state.doc.toString() ?? "";
    if (live) {
      const first = live.indexOf(draft.quote);
      if (first === -1 || live.indexOf(draft.quote, first + 1) !== -1) {
        setNotice("That passage is not unique in the draft — comment from the reader instead.");
        return;
      }
    }
    const start = data.contentMarkdown.indexOf(draft.quote);
    if (start === -1) {
      setNotice("Save your changes first, then comment on this passage.");
      return;
    }
    if (data.contentMarkdown.indexOf(draft.quote, start + 1) !== -1) {
      setNotice("That passage appears more than once — comment from the reader instead.");
      return;
    }
    try {
      await post(`${path}/comments`, {
        anchorSeq: data.artifact.headSeq,
        startOffsetUtf16: start,
        endOffsetUtf16: start + draft.quote.length,
        quoteExact: draft.quote,
        bodyMarkdown: draft.askAgent && !body.includes("@") ? `@agent ${body}` : body,
        ...(draft.askAgent ? { mentions: ["agent"] } : {}),
      });
      editor.current?.addAnchorByQuote(draft.quote);
      setDraft(null);
      setNotice("Comment added — it moves with the text");
      api<ArtifactResponse>(path)
        .then((next) => {
          if (pathRef.current === path) setData(next);
        })
        .catch(() => undefined);
    } catch (err) {
      setNotice(err instanceof ApiError ? `Could not anchor: ${err.code.replaceAll("_", " ")}` : String(err));
    }
  }

  const headSeq = data?.artifact.headSeq ?? 0;
  const lastMerge = merged.at(-1);
  const openComments = (data?.comments ?? []).filter((t) => t.status === "open");

  return (
    <div className="flex min-h-screen bg-paper">
      <AppRail ws={ws} me={me} active="documents" info={info} />
      <div className="flex min-w-0 flex-1 flex-col pb-[60px] lg:pb-0">
        <header className="flex min-h-[60px] flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line bg-surface px-5 py-2 max-lg:px-3 max-lg:py-1.5">
          <div className="flex min-w-0 flex-1 basis-80 items-center gap-2.5">
            <span className="flex h-[30px] flex-none items-center gap-[7px] rounded-full bg-orange-soft px-[11px] text-[12.5px] font-bold text-orange-ink">
              <span className="h-[7px] w-[7px] rounded-full bg-orange" /> Editing
            </span>
            <span className="truncate text-sm font-semibold">{data?.artifact.title ?? ""}</span>
            <span className="whitespace-nowrap text-[12.5px] text-muted max-sm:hidden">
              {status === "synced" ? "All changes saved" : status === "closed" ? "Disconnected" : "Connecting…"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 max-lg:w-full max-lg:justify-end">
            <fieldset
              aria-label="Editor view"
              className="m-0 flex gap-0.5 rounded-lg border-0 bg-paper-3 p-[3px] max-lg:order-2"
            >
              {(["write", "split", "preview"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={view === mode}
                  onClick={() => setView(mode)}
                  className={`min-h-8 rounded-md border-0 px-2.5 text-xs font-medium ${
                    view === mode ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {mode === "write" ? "Write" : mode === "split" ? "Split" : "Preview"}
                </button>
              ))}
            </fieldset>
            <div className="flex items-center" title={`Editing now: ${editors.join(", ")}`}>
              {editors.map((name, index) => (
                <span
                  key={name}
                  className={index === 0 ? "" : "-ml-0.5 shadow-[0_0_0_2px_#fff]"}
                  style={{ zIndex: editors.length - index }}
                >
                  <Avatar name={name} size={30} />
                </span>
              ))}
            </div>
            <button type="button" className={btnDark} disabled={finishing} onClick={() => void done()}>
              <Check size={15} /> {finishing ? "Saving…" : "Done"}
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-wrap items-stretch">
          <main className="relative min-w-0 flex-[999_1_640px] bg-surface pb-24">
            <div
              className={`sticky top-0 z-[3] flex justify-center px-4 py-3 max-lg:justify-start max-lg:overflow-x-auto max-lg:px-2.5 max-lg:py-2 ${view === "preview" ? "hidden" : ""}`}
            >
              <div
                role="toolbar"
                aria-label="Format"
                className="flex flex-wrap items-center gap-0.5 rounded-xl border border-line bg-surface p-[5px] shadow-[0_8px_24px_rgba(23,24,28,0.08)]"
              >
                <select
                  className="h-[34px] cursor-pointer rounded-lg border-0 bg-transparent pl-2.5 pr-7 text-[13px] font-medium outline-none hover:bg-paper-2"
                  aria-label="Paragraph style"
                  defaultValue="paragraph"
                  onChange={(event) => {
                    editor.current?.run(event.target.value === "heading" ? "heading" : "paragraph");
                    event.currentTarget.value = "paragraph";
                  }}
                >
                  <option value="paragraph">Paragraph</option>
                  <option value="heading">Heading</option>
                </select>
                <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
                <button
                  type="button"
                  className={`${toolbarButton} text-sm font-extrabold`}
                  aria-label="Bold"
                  title="Bold"
                  onClick={() => editor.current?.run("bold")}
                >
                  B
                </button>
                <button
                  type="button"
                  className={`${toolbarButton} font-serif text-[15px] italic`}
                  aria-label="Italic"
                  title="Italic"
                  onClick={() => editor.current?.run("italic")}
                >
                  I
                </button>
                <button
                  type="button"
                  className={toolbarButton}
                  aria-label="Strikethrough"
                  title="Strikethrough"
                  onClick={() => editor.current?.run("strike")}
                >
                  <Strikethrough size={16} />
                </button>
                <button
                  type="button"
                  className={toolbarButton}
                  aria-label="Inline code"
                  title="Inline code"
                  onClick={() => editor.current?.run("code")}
                >
                  <Code size={16} />
                </button>
                <button
                  type="button"
                  className={toolbarButton}
                  aria-label="Link"
                  title="Link"
                  onClick={() => editor.current?.run("link")}
                >
                  <LinkIcon size={16} />
                </button>
                <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
                <button
                  type="button"
                  className={toolbarButton}
                  aria-label="Bulleted list"
                  title="Bulleted list"
                  onClick={() => editor.current?.run("bullet")}
                >
                  <List size={16} />
                </button>
                <button
                  type="button"
                  className={toolbarButton}
                  aria-label="Checklist"
                  title="Checklist"
                  onClick={() => editor.current?.run("checklist")}
                >
                  <ListChecks size={16} />
                </button>
                <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
                <button
                  type="button"
                  className={`${toolbarButton} text-orange-ink`}
                  onClick={() => startComment(false)}
                >
                  <MessageSquare size={15} className="text-orange" /> Comment
                </button>
                <button type="button" className={`${toolbarButton} text-indigo-ink`} onClick={() => startComment(true)}>
                  <Sparkles size={13} className="text-indigo" fill="currentColor" /> Ask agent
                </button>
              </div>
            </div>

            {inTable ? (
              <div className="mx-auto mb-3 flex w-[min(760px,calc(100%-32px))] flex-wrap items-center gap-2 rounded-lg border border-line bg-pane px-3 py-2 text-[12.5px] text-muted">
                <button type="button" className={btnOutline} onClick={() => editor.current?.run("table-row")}>
                  + Row
                </button>
                <button type="button" className={btnOutline} onClick={() => editor.current?.run("table-column")}>
                  + Column
                </button>
                <button type="button" className={btnOutline} onClick={() => editor.current?.run("table-format")}>
                  Format table
                </button>
                <span>Tab moves between cells</span>
              </div>
            ) : null}

            {lastMerge ? (
              <div className="mx-auto mb-7 flex w-[min(760px,calc(100%-32px))] items-center gap-3 rounded-xl border border-[#DDE1FA] bg-indigo-soft px-3.5 py-3 text-[13.5px] leading-snug text-[#2B2E52]">
                <span className="flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full bg-indigo text-white">
                  <Sparkles size={12} fill="currentColor" />
                </span>
                <span className="flex-1">
                  The agent rewrote{" "}
                  <strong className="font-semibold">
                    {lastMerge.heading ? lastMerge.heading.replace(/^#+\s*/, "") : "the document"}
                  </strong>{" "}
                  while you were typing. It was merged in — your edits are untouched.
                </span>
                <button
                  type="button"
                  className="h-8 flex-none rounded-lg border border-indigo-line bg-white px-[11px] text-[12.5px] font-semibold text-indigo-ink"
                  onClick={() => editor.current?.scrollToHeading(lastMerge.heading ?? "")}
                >
                  Show me
                </button>
              </div>
            ) : null}

            <div
              className={`mx-auto w-full px-6 pb-16 pt-6 max-lg:px-3 ${
                view === "split" ? "max-w-[1440px]" : view === "preview" ? "max-w-[900px]" : "max-w-[900px]"
              }`}
            >
              <div className={view === "split" ? "grid min-w-0 gap-10 lg:grid-cols-2" : "min-w-0"}>
                <div className={`min-w-0 ${view === "preview" ? "hidden" : ""}`}>
                  <div ref={host} className="cm-host" data-testid="cm-host" />
                </div>
                {view !== "write" ? (
                  <div className="min-w-0 border-line-soft text-[16px] leading-[1.72] text-ink-3 lg:border-l lg:pl-10">
                    <MarkdownView source={liveMarkdown} highlights={[]} />
                  </div>
                ) : null}
              </div>
            </div>
          </main>

          <aside className="flex min-w-[300px] max-w-[400px] flex-[1_1_340px] flex-col gap-4 border-l border-line bg-pane px-4 py-5 max-lg:max-w-none max-lg:flex-[1_1_100%] max-lg:border-l-0 max-lg:border-t">
            <section className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
              <h2 className="text-sm font-bold">Live session</h2>
              <p className="text-[13.5px] leading-[1.55] text-ink-2">
                Readers still see <span className="font-mono">seq {headSeq}</span>. Your session becomes{" "}
                <strong className="font-semibold">seq {headSeq + 1}</strong> when the last editor clicks Done — or 60 s
                after everyone leaves.
              </p>
              <ol className="flex list-none flex-col gap-2.5 text-[13px]">
                {events.map((event) => (
                  <li key={event.id} className="flex items-center gap-2.5">
                    <span
                      className={`h-2 w-2 rounded-full ${event.tone === "green" ? "bg-green" : event.tone === "indigo" ? "bg-indigo" : "bg-orange"}`}
                    />
                    <span className="flex-1">{event.label}</span>
                    <span className="text-muted">{timeAgo(event.at)}</span>
                  </li>
                ))}
              </ol>
            </section>

            <section className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-4">
              <h2 className="text-sm font-bold">Comments move with the text</h2>
              <p className="text-[13.5px] leading-[1.55] text-ink-2">
                {openComments.length} open comment{openComments.length === 1 ? "" : "s"} pinned to live positions.
                Delete their text and they’ll be flagged for you, not lost.
              </p>
              <ul className="flex list-none flex-col gap-2 text-[12.5px] text-ink-2">
                {openComments.slice(0, 3).map((thread) => (
                  <li key={thread.id} className="flex items-center gap-2">
                    <span className="h-[7px] w-[7px] rounded-full bg-orange" />
                    <strong className="font-semibold">{thread.createdByName}</strong> · §{" "}
                    {thread.sectionHeading?.replace(/^#+\s*/, "") ?? "Document"}
                  </li>
                ))}
              </ul>
            </section>

            {draft ? (
              <form
                className="flex flex-col gap-2.5 rounded-xl border border-orange-line bg-surface p-4"
                onSubmit={submitComment}
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold">{draft.askAgent ? "Ask an agent" : "New comment"}</h2>
                  <button
                    type="button"
                    className="flex h-7 w-7 items-center justify-center rounded-lg border-0 bg-transparent text-muted hover:bg-paper-2"
                    onClick={() => setDraft(null)}
                    aria-label="Close"
                  >
                    <X size={16} />
                  </button>
                </div>
                <blockquote className="rounded-lg bg-[#FFF6E8] px-2.5 py-[7px] text-[12.5px] leading-normal text-[#5A4A33] shadow-[inset_2px_0_0_#F3B46E]">
                  “{draft.quote.slice(0, 140)}”
                </blockquote>
                <label className="flex flex-col gap-1.5 text-[12.5px] text-muted">
                  {draft.askAgent ? "What should the agent change?" : "Comment"}
                  <textarea
                    name="body"
                    rows={3}
                    required
                    // biome-ignore lint/a11y/noAutofocus: the composer opens from an explicit toolbar click
                    autoFocus
                    placeholder={draft.askAgent ? "Ask the agent to change this…" : "Leave a comment…"}
                    className={`${field} text-sm`}
                  />
                </label>
                <button type="submit" className={btnDark}>
                  {draft.askAgent ? "Ask agent" : "Comment"}
                </button>
              </form>
            ) : null}
          </aside>
        </div>
      </div>

      {hover && !menu ? (
        <div
          className="fixed z-40 hidden -translate-y-0.5 items-center gap-0.5 lg:flex"
          style={{ top: hover.top, left: Math.max(72, hover.left - 64) }}
        >
          <button
            type="button"
            className="flex h-[30px] w-7 items-center justify-center rounded-[7px] border-0 bg-transparent hover:bg-paper-2"
            aria-label="Insert block"
            onClick={() => openHandleMenu(hover)}
          >
            <Plus size={16} className="text-ink-2" />
          </button>
          <button
            type="button"
            draggable
            className="flex h-[30px] w-6 cursor-grab items-center justify-center rounded-[7px] border-0 bg-transparent active:cursor-grabbing"
            aria-label="Drag to move block"
            title="Drag to move block"
            onDragStart={(event) => {
              event.dataTransfer.setData("application/x-scholia-block", JSON.stringify(hover));
              event.dataTransfer.effectAllowed = "move";
            }}
          >
            <GripVertical size={14} className="text-faint" />
          </button>
        </div>
      ) : null}

      {menu ? (
        <div
          role="listbox"
          aria-label="Insert block"
          className="fixed z-50 w-[420px] max-w-[calc(100vw-24px)] rounded-2xl border border-line bg-surface p-2 shadow-popover"
          style={{ top: menu.top, left: menu.left }}
        >
          <div className="px-2.5 pb-2 pt-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted">
            Insert
          </div>
          <div className="grid grid-cols-2 gap-0.5">
            {filtered.map((block, index) => (
              <button
                key={block.name}
                type="button"
                role="option"
                aria-selected={index === menuIndex}
                className={`flex items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left hover:bg-paper-2 aria-selected:bg-paper-2 ${index === menuIndex ? "bg-paper-2" : ""}`}
                onMouseEnter={() => setMenuIndex(index)}
                onClick={() => insertBlock(block)}
              >
                <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg border border-paper-3 bg-paper">
                  <block.Icon size={16} className="text-ink-2" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <strong className="text-[13.5px] font-semibold">{block.name}</strong>
                  <small className="text-xs text-muted">{block.hint}</small>
                </span>
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex justify-between border-t border-line-soft px-2.5 pb-1 pt-2 text-xs text-muted">
            <span>↑↓ to move · ↵ to insert</span>
            <span>esc to close</span>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div
          className="fixed bottom-7 left-1/2 z-[80] max-w-[calc(100%-32px)] animate-rise rounded-2xl bg-rail px-4 py-2.5 text-[13.5px] text-white shadow-[0_18px_40px_rgba(23,24,28,0.28)] max-lg:bottom-[76px]"
          role="status"
        >
          {notice}
        </div>
      ) : null}
    </div>
  );
}
