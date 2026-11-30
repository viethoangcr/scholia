import { useEffect, useState } from "react";

type ApiStatus = "checking" | "online" | "offline";

const API_BASE_URL = import.meta.env.VITE_API_URL ?? "";

export function App() {
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");

  useEffect(() => {
    const controller = new AbortController();

    fetch(`${API_BASE_URL}/health`, { signal: controller.signal })
      .then((res) => setApiStatus(res.ok ? "online" : "offline"))
      .catch(() => setApiStatus("offline"));

    return () => controller.abort();
  }, []);

  return (
    <main className="shell">
      <header>
        <p className="eyebrow">Artifact service</p>
        <h1>Scholia</h1>
        <p className="lede">Agents write. Humans comment. Agents resolve.</p>
      </header>

      <section className="card">
        <h2>Scaffold ready</h2>
        <ul>
          <li>
            Stateless reader &amp; comment API — <code>apps/api</code>
          </li>
          <li>
            Read &amp; comment client — <code>apps/web</code>
          </li>
          <li>
            MCP server for agents — <code>packages/mcp</code>
          </li>
          <li>
            Design documents — <code>docs/specs</code>
          </li>
        </ul>
      </section>

      <footer>
        <span className={`dot dot--${apiStatus}`} aria-hidden="true" />
        API {apiStatus}
      </footer>
    </main>
  );
}
