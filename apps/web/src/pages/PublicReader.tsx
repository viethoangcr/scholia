import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { API_BASE_URL } from "../api";
import { MarkdownView } from "../reader/MarkdownView";
import { useTheme } from "../theme";

interface PublicArtifact {
  artifact: { id: string; title: string; headSeq: number; updatedAt: number };
  contentMarkdown: string;
}

/** Anonymous read-only view served from the edge cache (no comments, no history). */
export function PublicReader({ slug }: { slug: string }) {
  const [data, setData] = useState<PublicArtifact | null>(null);
  const [missing, setMissing] = useState(false);
  const { mode, cycle } = useTheme();
  const ThemeIcon = mode === "dark" ? Moon : mode === "light" ? Sun : Monitor;
  useEffect(() => {
    fetch(`${API_BASE_URL}/v1/public/artifacts/${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? (r.json() as Promise<PublicArtifact>) : Promise.reject(new Error(String(r.status)))))
      .then(setData)
      .catch(() => setMissing(true));
  }, [slug]);
  if (missing)
    return (
      <div className="grid min-h-screen place-items-center bg-surface p-6 text-sm text-muted">
        This link is no longer public.
      </div>
    );
  if (!data)
    return <div className="grid min-h-screen place-items-center bg-surface p-6 text-sm text-muted">Loading…</div>;
  const hasTitleHeading = /^\s*# /.test(data.contentMarkdown);
  return (
    <div className="min-h-screen bg-surface">
      <header className="mx-auto flex w-full max-w-[860px] flex-col gap-2 px-6 pb-8 pt-16 text-ink">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-[clamp(30px,4.2vw,40px)] font-extrabold leading-[1.1] tracking-[-0.03em] [text-wrap:balance]">
            {data.artifact.title}
          </h1>
          <button
            type="button"
            onClick={cycle}
            aria-label={`Theme: ${mode} (click to switch)`}
            title={`Theme: ${mode} (click to switch)`}
            className="mt-1 inline-flex h-9 w-9 flex-none cursor-pointer items-center justify-center rounded-lg border border-line bg-paper text-ink-2 hover:bg-paper-2 hover:text-ink"
          >
            <ThemeIcon size={16} />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[13.5px] text-muted">
          <span>Public · read-only</span>
          <span className="font-mono text-xs">v{data.artifact.headSeq}</span>
        </div>
      </header>
      <article
        className={`mx-auto w-full max-w-[860px] px-6 pb-24 text-[17px] leading-[1.72] text-ink-3 ${
          hasTitleHeading ? "[&>.markdown-body>h1:first-of-type]:hidden" : ""
        }`}
      >
        <MarkdownView source={data.contentMarkdown} highlights={[]} />
      </article>
    </div>
  );
}
