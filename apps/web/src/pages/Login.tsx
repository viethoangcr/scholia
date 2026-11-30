import { type FormEvent, useState } from "react";
import { ApiError, post } from "../api";
import { navigate } from "../router";

export function Login({ onDone, signedIn }: { onDone: () => void; signedIn: boolean }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    try {
      if (signedIn) {
        const slug = String(form.get("slug"));
        await post("/v1/workspaces", { slug, name: String(form.get("name")) });
        navigate(`/w/${slug}`);
      } else if (mode === "signup") {
        await post("/v1/auth/signup", {
          email: form.get("email"),
          password: form.get("password"),
          displayName: form.get("displayName"),
        });
        navigate("/");
      } else {
        await post("/v1/auth/login", { email: form.get("email"), password: form.get("password") });
        if (window.location.pathname.startsWith("/login")) navigate("/");
      }
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.code.replaceAll("_", " ") : "Something went wrong");
    }
  }

  return (
    <main className="auth">
      <form className="card auth-card" onSubmit={submit}>
        <h1>Scholia</h1>
        <p className="muted">Agents write. Humans comment. Agents resolve.</p>
        {signedIn ? (
          <>
            <h2>Create a workspace</h2>
            <label>
              Name
              <input name="name" required placeholder="Platform engineering" />
            </label>
            <label>
              Slug
              <input name="slug" required pattern="[a-z0-9][a-z0-9-]{1,62}" placeholder="platform-eng" />
            </label>
          </>
        ) : (
          <>
            <div className="segmented" role="tablist">
              <button type="button" aria-pressed={mode === "login"} onClick={() => setMode("login")}>
                Sign in
              </button>
              <button type="button" aria-pressed={mode === "signup"} onClick={() => setMode("signup")}>
                Create account
              </button>
            </div>
            {mode === "signup" ? (
              <label>
                Display name
                <input name="displayName" required autoComplete="name" />
              </label>
            ) : null}
            <label>
              Email
              <input name="email" type="email" required autoComplete="email" />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                required
                minLength={8}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
              />
            </label>
          </>
        )}
        {error ? <p className="error">{error}</p> : null}
        <button type="submit" className="button primary">
          {signedIn ? "Create workspace" : mode === "login" ? "Sign in" : "Create account"}
        </button>
      </form>
    </main>
  );
}
