import { Check, ChevronLeft } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { type AgentToken, ApiError, api, type Me, type Member, post, type Role } from "../api";
import { Select } from "../components/Select";
import { AppearanceSettings } from "../components/ThemePicker";
import { Link } from "../router";
import { AppRail, useShellInfo } from "../shell";
import { Avatar, Badge, btnDark, btnPrimary, card, copyText, field, timeAgo } from "../ui";

const ROLE_TONE = { owner: "blue", editor: "blue", commenter: "amber", viewer: "neutral" } as const;

const ROLE_CAPABILITY: Record<Role, string> = {
  owner: "Everything, incl. tokens",
  editor: "Comment, edit",
  commenter: "Read and comment",
  viewer: "Read only",
};

const dangerButton =
  "inline-flex min-h-9 items-center rounded-lg border border-[var(--color-callout-danger-border)] bg-surface px-3 text-[13px] font-medium text-red hover:bg-red-soft";

export function Settings({ ws, me }: { ws: string; me: Me }) {
  const info = useShellInfo(ws);
  const [tab, setTab] = useState<"agents" | "members" | "appearance">("agents");
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [tokenRole, setTokenRole] = useState("editor");
  const [inviteRole, setInviteRole] = useState("commenter");
  const role = me.workspaces.find((w) => w.slug === ws || w.id === ws)?.role;

  const load = useCallback(() => {
    api<{ tokens: AgentToken[] }>(`/v1/workspaces/${ws}/tokens`)
      .then((r) => setTokens(r.tokens))
      .catch(() => setTokens([]));
    api<{ members: Member[] }>(`/v1/workspaces/${ws}/members`).then((r) => setMembers(r.members));
  }, [ws]);
  useEffect(load, [load]);

  async function createToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const res = await post<{ token: AgentToken; secret: string }>(`/v1/workspaces/${ws}/tokens`, {
        name: form.get("name"),
        role: form.get("role"),
      });
      setCreated({ name: res.token.name, secret: res.secret });
      event.currentTarget?.reset();
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.code : String(err));
    }
  }

  async function addMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await post(`/v1/workspaces/${ws}/members`, { email: form.get("email"), role: form.get("role") });
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.code.replaceAll("_", " ") : String(err));
    }
  }

  // Same-origin deploys (and the Vite dev proxy) serve the API from the page's own origin.
  const apiUrl = import.meta.env.VITE_API_URL || window.location.origin;
  const active = tokens.filter((t) => !t.revokedAt);

  return (
    <div className="flex min-h-screen bg-paper">
      <AppRail ws={ws} me={me} active="settings" info={info} />
      <main className="min-w-0 flex-1 overflow-x-hidden max-lg:pb-[60px]">
        <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-5 px-6 pb-14 pt-7">
          <Link
            href={`/w/${ws}`}
            className="flex min-h-10 w-max items-center gap-1.5 text-[13px] font-medium text-ink-2 hover:text-ink hover:no-underline"
          >
            <ChevronLeft size={16} /> {info.workspace?.name ?? ws}
          </Link>
          <h1 className="font-display text-[26px] font-bold tracking-[-0.02em]">Workspace settings</h1>

          <div role="tablist" aria-label="Settings sections" className="flex gap-1 border-b border-line">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "agents"}
              onClick={() => setTab("agents")}
              className={`-mb-px min-h-11 cursor-pointer border-0 border-b-2 bg-transparent px-3.5 text-sm font-semibold ${
                tab === "agents" ? "border-b-ink text-ink" : "border-b-transparent text-muted hover:text-ink"
              }`}
            >
              Agents · {active.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "members"}
              onClick={() => setTab("members")}
              className={`-mb-px min-h-11 cursor-pointer border-0 border-b-2 bg-transparent px-3.5 text-sm font-semibold ${
                tab === "members" ? "border-b-ink text-ink" : "border-b-transparent text-muted hover:text-ink"
              }`}
            >
              Members · {members.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "appearance"}
              onClick={() => setTab("appearance")}
              className={`-mb-px min-h-11 cursor-pointer border-0 border-b-2 bg-transparent px-3.5 text-sm font-semibold ${
                tab === "appearance" ? "border-b-ink text-ink" : "border-b-transparent text-muted hover:text-ink"
              }`}
            >
              Appearance
            </button>
          </div>
          {error ? <p className="text-[13px] text-red">{error}</p> : null}

          {tab === "agents" ? (
            <>
              {created ? (
                <section
                  aria-labelledby="new-token"
                  className="flex flex-col gap-3.5 rounded-xl border border-indigo-line bg-surface p-5"
                >
                  <h2 id="new-token" className="flex items-center gap-2 text-base font-semibold">
                    <Check size={18} className="text-green" /> “{created.name}” is ready
                  </h2>
                  <p className="text-sm text-ink-2">
                    Copy this token now. We only store its hash, so it won’t be shown again.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <code className="min-w-0 flex-1 basis-[360px] overflow-x-auto whitespace-nowrap rounded-lg border border-line bg-paper px-3.5 py-3 font-mono text-[13px]">
                      {created.secret}
                    </code>
                    <button
                      type="button"
                      className={btnPrimary}
                      onClick={() => {
                        setCopied(false);
                        setError(null);
                        void copyText(created.secret)
                          .then(() => {
                            setCopied(true);
                            setTimeout(() => setCopied(false), 1500);
                          })
                          .catch(() => setError("Could not copy the token — select it and copy manually."));
                      }}
                    >
                      {copied ? "Copied" : "Copy token"}
                    </button>
                  </div>
                  <details open className="text-[13px]">
                    <summary className="flex min-h-8 cursor-pointer items-center font-semibold">
                      Add to your agent
                    </summary>
                    <pre className="mt-2 overflow-x-auto rounded-[10px] border border-[var(--color-code-border)] bg-[var(--color-code-bg)] px-4 py-3.5 font-mono text-[12.5px] leading-[1.6] text-[var(--color-code-ink)]">
                      {`claude mcp add scholia -e SCHOLIA_API_URL=${apiUrl} -e SCHOLIA_TOKEN=$SCHOLIA_TOKEN \\\n  -- node packages/mcp/dist/index.js --workspace ${ws}`}
                    </pre>
                  </details>
                </section>
              ) : null}

              <section aria-labelledby="agent-tokens" className={`${card} overflow-hidden`}>
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div>
                    <h2 id="agent-tokens" className="text-base font-semibold">
                      Agent tokens
                    </h2>
                    <p className="text-[13px] text-muted">Each token acts with one role across this workspace.</p>
                  </div>
                  {role === "owner" ? (
                    <form className="flex flex-wrap items-center gap-2" onSubmit={createToken}>
                      <input
                        name="name"
                        required
                        placeholder="Claude Code MCP"
                        aria-label="Token name"
                        className={`${field} w-[180px] text-sm`}
                      />
                      <Select
                        name="role"
                        ariaLabel="Token role"
                        value={tokenRole}
                        onChange={setTokenRole}
                        className="min-w-[128px]"
                        options={[
                          { value: "editor", label: "Editor" },
                          { value: "commenter", label: "Commenter" },
                          { value: "viewer", label: "Viewer" },
                        ]}
                      />
                      <button type="submit" className={btnDark}>
                        New token
                      </button>
                    </form>
                  ) : null}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-full border-collapse text-sm lg:min-w-[680px]">
                    <thead>
                      <tr className="border-t border-line-soft text-left text-xs text-muted">
                        <th className="px-5 py-2.5 font-medium">Name</th>
                        <th className="px-3 py-2.5 font-medium">Role</th>
                        <th className="px-3 py-2.5 font-medium">Last used</th>
                        <th className="hidden px-3 py-2.5 font-medium lg:table-cell">Expires</th>
                        <th className="px-5 py-2.5">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {tokens.map((t) => (
                        <tr key={t.id} className="border-t border-line-soft">
                          <td className="px-5 py-3">
                            <strong className="block font-semibold">{t.name}</strong>
                            <span className="block max-w-[150px] truncate font-mono text-xs text-muted">
                              {t.id.slice(0, 12)}…
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <span title={ROLE_CAPABILITY[t.role]}>
                              <Badge tone={ROLE_TONE[t.role]}>
                                <span className="capitalize">{t.role}</span>
                              </Badge>
                            </span>
                          </td>
                          <td className="px-3 py-3 text-ink-2">{t.lastUsedAt ? timeAgo(t.lastUsedAt) : "Never"}</td>
                          <td className="hidden px-3 py-3 text-ink-2 lg:table-cell">
                            {t.revokedAt
                              ? "Revoked"
                              : t.expiresAt
                                ? new Date(t.expiresAt).toLocaleDateString()
                                : "Never"}
                          </td>
                          <td className="px-5 py-3 text-right">
                            {!t.revokedAt && role === "owner" ? (
                              <button
                                type="button"
                                className={dangerButton}
                                onClick={() =>
                                  void api(`/v1/workspaces/${ws}/tokens/${t.id}`, { method: "DELETE" }).then(load)
                                }
                              >
                                Revoke
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : tab === "appearance" ? (
            <AppearanceSettings />
          ) : (
            <section aria-label="Members" className={`${card} overflow-hidden`}>
              {role === "owner" ? (
                <form
                  className="flex flex-wrap items-end gap-2 border-b border-line-soft px-5 py-4"
                  onSubmit={addMember}
                >
                  <label className="flex flex-1 basis-[280px] flex-col gap-1 text-xs text-muted">
                    Invite by email
                    <input
                      name="email"
                      type="email"
                      required
                      placeholder="linh@example.com"
                      className={`${field} text-sm`}
                    />
                  </label>
                  <div className="flex flex-col gap-1 text-xs text-muted">
                    <span>Role</span>
                    <Select
                      name="role"
                      ariaLabel="Member role"
                      value={inviteRole}
                      onChange={setInviteRole}
                      className="min-w-[140px]"
                      options={[
                        { value: "owner", label: "Owner" },
                        { value: "editor", label: "Editor" },
                        { value: "commenter", label: "Commenter" },
                        { value: "viewer", label: "Viewer" },
                      ]}
                    />
                  </div>
                  <button type="submit" className={btnDark}>
                    Invite
                  </button>
                </form>
              ) : null}
              <ul className="m-0 list-none p-0">
                {members.map((m, i) => (
                  <li
                    key={m.id}
                    className={`flex flex-wrap items-center gap-3 px-5 py-3 ${i > 0 ? "border-t border-line-soft" : ""}`}
                  >
                    <Avatar name={m.displayName} size={32} />
                    <span className="flex flex-1 basis-[200px] flex-col">
                      <strong className="text-sm font-semibold">{m.displayName}</strong>
                      <span className="text-xs text-muted">{m.email}</span>
                    </span>
                    <span className="hidden w-[220px] flex-none text-[13px] text-ink-2 lg:block">
                      {ROLE_CAPABILITY[m.role]}
                    </span>
                    <span title={ROLE_CAPABILITY[m.role]}>
                      <Badge tone={ROLE_TONE[m.role]}>
                        <span className="capitalize">{m.role}</span>
                      </Badge>
                    </span>
                    {role === "owner" && m.id !== me.user.id ? (
                      <button
                        type="button"
                        className={`${dangerButton} ml-auto`}
                        onClick={() =>
                          void api(`/v1/workspaces/${ws}/members/${m.id}`, { method: "DELETE" })
                            .then(load)
                            .catch((err: unknown) =>
                              setError(err instanceof ApiError ? err.code.replaceAll("_", " ") : String(err)),
                            )
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
