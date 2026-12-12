import { AlertTriangle, Check, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, type ArtifactResponse, api, artifactPath, type Folder, type Member, patch, post } from "../api";
import { btnDark, btnOutline, btnPrimary, copyText, field } from "../ui";

function CopyField({ value, label, accent = false }: { value: string; label: string; accent?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="flex gap-2">
      <code
        className={`min-w-0 flex-1 truncate rounded-lg px-3 py-2.5 font-mono text-[12.5px] ${
          accent ? "bg-indigo-soft text-indigo-ink" : "bg-paper text-ink-2"
        }`}
      >
        {value}
      </code>
      <button
        type="button"
        className={accent ? btnPrimary : btnOutline}
        onClick={() => {
          setError(false);
          void copyText(value)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            })
            .catch(() => setError(true));
        }}
      >
        {error ? "Copy failed" : copied ? "Copied" : label}
      </button>
    </div>
  );
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? err.code.replaceAll("_", " ") : String(err);
}

export function SharePopover({
  ws,
  data,
  canEdit,
  canReview,
  onClose,
  onChanged,
}: {
  ws: string;
  data: ArtifactResponse;
  canEdit: boolean;
  canReview: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { artifact, urls } = data;
  const [busy, setBusy] = useState(false);
  const [publicError, setPublicError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const closeHandler = useRef(onClose);
  closeHandler.current = onClose;
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folderId, setFolderId] = useState(artifact.folderId ?? "");
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [reviewer, setReviewer] = useState("");
  const [note, setNote] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewedName, setReviewedName] = useState<string | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeHandler.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    api<{ folders: Folder[] }>(`/v1/workspaces/${ws}/folders`)
      .then((r) => setFolders(r.folders))
      .catch(() => setFolders([]));
    api<{ members: Member[] }>(`/v1/workspaces/${ws}/members`)
      .then((r) => setMembers(r.members))
      .catch(() => setMembers([]));
  }, [ws]);

  useEffect(() => {
    setFolderId(artifact.folderId ?? "");
  }, [artifact.folderId]);

  const toggle = async () => {
    setBusy(true);
    setPublicError(null);
    try {
      await post(`${artifactPath(ws, artifact.id)}/share`, { isPublic: !artifact.isPublic });
      onChanged();
    } catch (err) {
      setPublicError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  async function moveToFolder(next: string) {
    const previous = folderId;
    setFolderId(next);
    setFolderError(null);
    setFolderBusy(true);
    try {
      await patch(artifactPath(ws, artifact.id), { folderId: next || null });
      onChanged();
    } catch (err) {
      setFolderId(previous);
      setFolderError(errorText(err));
    } finally {
      setFolderBusy(false);
    }
  }

  async function requestReview() {
    const member = members.find((m) => m.id === reviewer);
    if (!member) return;
    setReviewError(null);
    setReviewedName(null);
    setReviewBusy(true);
    try {
      await post(`${artifactPath(ws, artifact.id)}/review-requests`, {
        requestedOf: member.email,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setReviewedName(member.displayName);
      setNote("");
    } catch (err) {
      setReviewError(errorText(err));
    } finally {
      setReviewBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-label="Share"
      className="absolute right-0 top-full z-50 mt-2 flex max-h-[calc(100vh-120px)] w-[min(472px,calc(100vw-24px))] flex-col gap-4 overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-popover"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[17px] font-semibold">Share</h2>
        <button
          ref={closeRef}
          type="button"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border-0 bg-transparent text-ink-2 hover:bg-paper-2"
          onClick={onClose}
          aria-label="Close"
        >
          <X size={18} />
        </button>
      </div>

      <section className="flex flex-col gap-2.5">
        <h3 className="text-[13px] font-medium text-muted">Workspace link</h3>
        <CopyField value={urls.workspace} label="Copy" />
        <p className="text-[13px] text-ink-2">Members can open it. Commenters and up can comment.</p>
      </section>

      <hr className="border-0 border-t border-line-soft" />

      <section className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="flex flex-1 flex-col gap-1">
            <span className="text-sm font-semibold">Public read-only link</span>
            <span className="text-[13px] leading-normal text-ink-2">
              Anyone with the link can read the latest version. No sign-in, no comments, no history.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={artifact.isPublic}
            aria-label="Public read-only link"
            disabled={busy || !canEdit}
            title={canEdit ? undefined : "Only editors can change sharing"}
            onClick={() => void toggle()}
            className={`relative mt-0.5 h-7 w-12 flex-none rounded-full border-0 transition-colors ${
              artifact.isPublic ? "bg-indigo" : "bg-field-strong"
            }`}
          >
            <span
              className={`absolute top-[3px] h-[22px] w-[22px] rounded-full bg-white shadow-sm transition-all ${
                artifact.isPublic ? "left-[23px]" : "left-[3px]"
              }`}
            />
          </button>
        </div>
        {publicError ? <p className="text-[12.5px] text-red">{publicError}</p> : null}
        {artifact.isPublic && urls.public ? (
          <>
            <CopyField value={urls.public} label="Copy" accent />
            <p className="flex gap-2.5 rounded-[10px] bg-orange-soft p-3 text-[13px] leading-normal text-orange-ink">
              <AlertTriangle size={16} className="mt-0.5 flex-none" />
              <span>Agent patches go live on this link immediately. Open comments are never shown publicly.</span>
            </p>
          </>
        ) : null}
      </section>

      <hr className="border-0 border-t border-line-soft" />

      <section className="flex flex-col gap-2">
        <label htmlFor="share-folder" className="text-[13px] font-medium text-muted">
          Move to folder
        </label>
        <select
          id="share-folder"
          value={folderId}
          disabled={folderBusy || !canEdit}
          title={canEdit ? undefined : "Only editors can move documents"}
          onChange={(event) => void moveToFolder(event.target.value)}
          className={`${field} text-sm`}
        >
          <option value="">No folder</option>
          {folders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
        </select>
        {folderError ? <p className="text-[12.5px] text-red">{folderError}</p> : null}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-medium text-muted">Request review</h3>
        <select
          aria-label="Reviewer"
          value={reviewer}
          disabled={reviewBusy}
          onChange={(event) => setReviewer(event.target.value)}
          className={`${field} text-sm`}
        >
          <option value="">Choose a member</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.displayName}
            </option>
          ))}
        </select>
        <input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Add a note (optional)"
          aria-label="Review note"
          className={`${field} text-sm`}
        />
        <button
          type="button"
          className={`${btnDark} self-start`}
          disabled={!reviewer || reviewBusy || !canReview}
          title={canReview ? undefined : "Commenters and editors can request a review"}
          onClick={() => void requestReview()}
        >
          {reviewBusy ? "Requesting…" : "Request review"}
        </button>
        {reviewError ? <p className="text-[12.5px] text-red">{reviewError}</p> : null}
        {reviewedName ? (
          <p className="flex items-center gap-1.5 text-[12.5px] text-green-ink" role="status">
            <Check size={14} /> Asked {reviewedName} to review
          </p>
        ) : null}
      </section>

      <hr className="border-0 border-t border-line-soft" />

      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-medium text-muted">For agents · artifact_read id</h3>
        <CopyField value={artifact.id} label="Copy ID" />
      </section>
    </div>
  );
}
