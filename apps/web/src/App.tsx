import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { api, type Me } from "./api";
import { PublicReader } from "./pages/PublicReader";
import { Reader } from "./pages/Reader";
import { match, navigate, usePath } from "./router";

// Only the reader routes ship in the default bundle; everything else is fetched on navigation.
const EditSession = lazy(() => import("./pages/EditSession").then((m) => ({ default: m.EditSession })));
const History = lazy(() => import("./pages/History").then((m) => ({ default: m.History })));
const Login = lazy(() => import("./pages/Login").then((m) => ({ default: m.Login })));
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));
const WorkspaceHome = lazy(() => import("./pages/WorkspaceHome").then((m) => ({ default: m.WorkspaceHome })));

export function App() {
  return (
    <Suspense fallback={<div className="grid min-h-[60vh] place-items-center p-6 text-muted">Loading…</div>}>
      <Routes />
    </Suspense>
  );
}

function Routes() {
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
  if (me === undefined) return <div className="grid min-h-[60vh] place-items-center p-6 text-muted">Loading…</div>;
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
