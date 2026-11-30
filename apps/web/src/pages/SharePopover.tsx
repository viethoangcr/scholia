import { AlertTriangle, X } from "lucide-react";
import { useState } from "react";
import { type ArtifactResponse, artifactPath, post } from "../api";

function CopyField({ value, label, accent = false }: { value: string; label: string; accent?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <code className={accent ? "accent" : ""}>{value}</code>
      <button
        type="button"
        className={`button ${accent ? "primary" : ""}`}
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? "Copied" : label}
      </button>
    </div>
  );
}

export function SharePopover({
  ws,
  data,
  onClose,
  onChanged,
}: {
  ws: string;
  data: ArtifactResponse;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { artifact, urls } = data;
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setBusy(true);
    try {
      await post(`${artifactPath(ws, artifact.id)}/share`, { isPublic: !artifact.isPublic });
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="popover card share" role="dialog" aria-label="Share">
      <div className="row between">
        <h2>Share</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
      </div>
      <div className="muted small">Workspace link</div>
      <CopyField value={urls.workspace} label="Copy" />
      <p className="muted small">Members can open it. Commenters and up can comment.</p>
      <hr />
      <div className="row between">
        <div>
          <strong>Public read-only link</strong>
          <p className="muted small">
            Anyone with the link can read the latest version. No sign-in, no comments, no history.
          </p>
        </div>
        <input
          type="checkbox"
          className="switch"
          aria-label="Public read-only link"
          checked={artifact.isPublic}
          disabled={busy}
          onChange={() => void toggle()}
        />
      </div>
      {artifact.isPublic && urls.public ? (
        <>
          <CopyField value={urls.public} label="Copy" accent />
          <p className="warning-note small">
            <AlertTriangle size={16} /> Agent patches go live on this link immediately. Open comments are never shown
            publicly.
          </p>
        </>
      ) : null}
      <hr />
      <div className="muted small">For agents · artifact_read id</div>
      <CopyField value={artifact.id} label="Copy ID" />
    </div>
  );
}
