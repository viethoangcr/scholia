import { useCallback, useEffect, useState } from "react";
import { api, type Me } from "./api";
import { EditSession } from "./pages/EditSession";
import { History } from "./pages/History";
import { Login } from "./pages/Login";
import { PublicReader } from "./pages/PublicReader";
import { Reader } from "./pages/Reader";
import { Settings } from "./pages/Settings";
import { WorkspaceHome } from "./pages/WorkspaceHome";
import { match, navigate, usePath } from "./router";

export function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const refreshMe = useCallback(() => {
    api<Me>("/v1/me")
      .then(setMe)
      .catch(() => setMe(null));
  }, []);
  useEffect(refreshMe, [refreshMe]);

  const publicMatch = match("/p/:slug", path);
  if (publicMatch?.slug) return <PublicReader slug={publicMatch.slug} />;
  if (me === undefined) return <div className="center muted">Loading…</div>;
  if (me === null || path.startsWith("/login")) return <Login onDone={refreshMe} signedIn={!!me} />;

  const routes: [string, (p: Record<string, string>) => React.ReactNode][] = [
    ["/w/:ws/a/:id/edit", (p) => <EditSession ws={p.ws ?? ""} id={p.id ?? ""} me={me} />],
    ["/w/:ws/a/:id/history", (p) => <History ws={p.ws ?? ""} id={p.id ?? ""} />],
    ["/w/:ws/a/:id", (p) => <Reader ws={p.ws ?? ""} id={p.id ?? ""} me={me} />],
    ["/w/:ws/settings", (p) => <Settings ws={p.ws ?? ""} me={me} />],
    ["/w/:ws", (p) => <WorkspaceHome ws={p.ws ?? ""} me={me} onWorkspacesChanged={refreshMe} />],
  ];
  for (const [pattern, render] of routes) {
    const params = match(pattern, path);
    if (params) return render(params);
  }
  const first = me.workspaces[0];
  if (first) {
    queueMicrotask(() => navigate(`/w/${first.slug}`, { replace: true }));
    return null;
  }
  return <Login onDone={refreshMe} signedIn />;
}
