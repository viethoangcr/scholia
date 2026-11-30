import { useEffect, useState } from "react";
import { API_BASE_URL } from "../api";
import { MarkdownView } from "../reader/MarkdownView";

interface PublicArtifact {
  artifact: { id: string; title: string; headSeq: number; updatedAt: number };
  contentMarkdown: string;
}

/** Anonymous read-only view served from the edge cache (no comments, no history). */
export function PublicReader({ slug }: { slug: string }) {
  const [data, setData] = useState<PublicArtifact | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    fetch(`${API_BASE_URL}/v1/public/artifacts/${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? (r.json() as Promise<PublicArtifact>) : Promise.reject(new Error(String(r.status)))))
      .then(setData)
      .catch(() => setMissing(true));
  }, [slug]);
  if (missing) return <div className="center muted">This link is no longer public.</div>;
  if (!data) return <div className="center muted">Loading…</div>;
  return (
    <div className="public-reader">
      <header className="topbar">
        <h1 className="topbar-title">{data.artifact.title}</h1>
        <span className="seq-badge mono">seq {data.artifact.headSeq}</span>
        <span className="muted small">Public read-only</span>
      </header>
      <article className="document card public">
        <MarkdownView source={data.contentMarkdown} highlights={[]} />
      </article>
    </div>
  );
}
