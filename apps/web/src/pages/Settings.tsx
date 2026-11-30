import { Check, ChevronLeft } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { type AgentToken, ApiError, api, type Me, type Member, post } from "../api";
import { Link } from "../router";
import { Badge, timeAgo } from "../ui";

export function Settings({ ws, me }: { ws: string; me: Me }) {
  const [tab, setTab] = useState<"agents" | "members">("agents");
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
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
    <main className="settings">
      <Link href={`/w/${ws}`} className="crumb muted">
        <ChevronLeft size={16} /> {ws}
      </Link>
      <h1>Agents &amp; members</h1>
      <div className="tabs" role="tablist">
        <button type="button" aria-pressed={tab === "agents"} onClick={() => setTab("agents")}>
          Agents · {active.length}
        </button>
        <button type="button" aria-pressed={tab === "members"} onClick={() => setTab("members")}>
          Members · {members.length}
        </button>
      </div>
      {error ? <p className="error">{error}</p> : null}

      {tab === "agents" ? (
        <>
          {created ? (
            <section className="card token-ready">
              <h2>
                <Check size={18} /> “{created.name}” is ready
              </h2>
              <p>Copy this token now. We only store its hash, so it won’t be shown again.</p>
              <div className="copy-field">
                <code>{created.secret}</code>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => void navigator.clipboard?.writeText(created.secret)}
                >
                  Copy token
                </button>
              </div>
              <h3>Add to your agent</h3>
              <pre className="terminal">
                {`claude mcp add scholia -e SCHOLIA_API_URL=${apiUrl} -e SCHOLIA_TOKEN=$SCHOLIA_TOKEN \\\n  -- node packages/mcp/dist/index.js --workspace ${ws}`}
              </pre>
            </section>
          ) : null}
          <section className="card">
            <div className="row between card-head">
              <div>
                <h2>Agent tokens</h2>
                <p className="muted small">Each token acts with one role across this workspace.</p>
              </div>
              {role === "owner" ? (
                <form className="row" onSubmit={createToken}>
                  <input name="name" required placeholder="Claude Code MCP" aria-label="Token name" />
                  <select name="role" defaultValue="editor" aria-label="Token role">
                    <option value="editor">Editor</option>
                    <option value="commenter">Commenter</option>
                    <option value="viewer">Viewer</option>
                  </select>
                  <button type="submit" className="button dark">
                    New token
                  </button>
                </form>
              ) : null}
            </div>
            <table className="plain-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Last used</th>
                  <th>Expires</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id} className={t.revokedAt ? "revoked" : ""}>
                    <td>
                      <strong>{t.name}</strong>
                      <div className="mono small muted">{t.id.slice(0, 12)}…</div>
                    </td>
                    <td>
                      <Badge tone={t.role === "editor" ? "blue" : "amber"}>{t.role}</Badge>
                    </td>
                    <td>{t.lastUsedAt ? timeAgo(t.lastUsedAt) : "Never"}</td>
                    <td>
                      {t.revokedAt ? "Revoked" : t.expiresAt ? new Date(t.expiresAt).toLocaleDateString() : "Never"}
                    </td>
                    <td className="end">
                      {!t.revokedAt && role === "owner" ? (
                        <button
                          type="button"
                          className="button danger"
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
          </section>
        </>
      ) : (
        <section className="card">
          <div className="row between card-head">
            <h2>Members</h2>
            {role === "owner" ? (
              <form className="row" onSubmit={addMember}>
                <input name="email" type="email" required placeholder="linh@example.com" aria-label="Member email" />
                <select name="role" defaultValue="commenter" aria-label="Member role">
                  <option value="owner">Owner</option>
                  <option value="editor">Editor</option>
                  <option value="commenter">Commenter</option>
                  <option value="viewer">Viewer</option>
                </select>
                <button type="submit" className="button dark">
                  Add member
                </button>
              </form>
            ) : null}
          </div>
          <table className="plain-table">
            <tbody>
              {members.map((m) => (
                <tr key={m.id}>
                  <td>
                    <strong>{m.displayName}</strong>
                    <div className="muted small">{m.email}</div>
                  </td>
                  <td>
                    <Badge tone={m.role === "owner" || m.role === "editor" ? "blue" : "amber"}>{m.role}</Badge>
                  </td>
                  <td className="end">
                    {role === "owner" && m.id !== me.user.id ? (
                      <button
                        type="button"
                        className="button danger"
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
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
