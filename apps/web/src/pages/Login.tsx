import { Monitor, Moon, Sun } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError, post } from "../api";
import { navigate } from "../router";
import { useTheme } from "../theme";
import { btnDark, field } from "../ui";

const label = "flex flex-col gap-1.5 text-[12.5px] text-muted";

export function Login({ onDone, signedIn }: { onDone: () => void; signedIn: boolean }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState<string | null>(null);
  const { mode: themeMode, cycle } = useTheme();
  const ThemeIcon = themeMode === "dark" ? Moon : themeMode === "light" ? Sun : Monitor;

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
    <main className="relative grid min-h-screen place-items-center bg-paper px-4 py-10">
      <button
        type="button"
        onClick={cycle}
        aria-label={`Theme: ${themeMode} (click to switch)`}
        title={`Theme: ${themeMode} (click to switch)`}
        className="absolute right-4 top-4 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink-2 hover:bg-paper-2 hover:text-ink"
      >
        <ThemeIcon size={16} />
      </button>
      <form
        className="flex w-full max-w-[400px] flex-col gap-3.5 rounded-2xl border border-line bg-surface p-7 shadow-sm"
        onSubmit={submit}
      >
        <h1 className="text-2xl font-extrabold tracking-[-0.02em]">Scholia</h1>
        <p className="text-sm text-muted">Agents write. Humans comment. Agents resolve.</p>
        {signedIn ? (
          <>
            <h2 className="pt-1 text-base font-semibold">Create a workspace</h2>
            <label className={label}>
              Name
              <input name="name" required placeholder="Platform engineering" className={`${field} text-sm`} />
            </label>
            <label className={label}>
              Slug
              <input
                name="slug"
                required
                pattern="[a-z0-9][a-z0-9\\-]{1,62}"
                placeholder="platform-eng"
                className={`${field} text-sm`}
              />
            </label>
          </>
        ) : (
          <>
            <fieldset aria-label="Authentication" className="flex min-w-0 gap-1 rounded-[10px] bg-paper-3 p-1">
              <button
                type="button"
                aria-pressed={mode === "login"}
                onClick={() => setMode("login")}
                className={`min-h-9 flex-1 rounded-[7px] border-0 text-[13px] font-medium ${
                  mode === "login" ? "bg-surface text-ink shadow-sm" : "text-ink-2"
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                aria-pressed={mode === "signup"}
                onClick={() => setMode("signup")}
                className={`min-h-9 flex-1 rounded-[7px] border-0 text-[13px] font-medium ${
                  mode === "signup" ? "bg-surface text-ink shadow-sm" : "text-ink-2"
                }`}
              >
                Create account
              </button>
            </fieldset>
            {mode === "signup" ? (
              <label className={label}>
                Display name
                <input name="displayName" required autoComplete="name" className={`${field} text-sm`} />
              </label>
            ) : null}
            <label className={label}>
              Email
              <input name="email" type="email" required autoComplete="email" className={`${field} text-sm`} />
            </label>
            <label className={label}>
              Password
              <input
                name="password"
                type="password"
                required
                minLength={8}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                className={`${field} text-sm`}
              />
            </label>
          </>
        )}
        {error ? <p className="text-[13px] text-red">{error}</p> : null}
        <button type="submit" className={`${btnDark} mt-1`}>
          {signedIn ? "Create workspace" : mode === "login" ? "Sign in" : "Create account"}
        </button>
      </form>
    </main>
  );
}
