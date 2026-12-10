"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { IconLayers, IconQuote, IconSearchOff, IconShield, Logo } from "./icons";

const PROMISES = [
  { icon: IconQuote, title: "Every answer is cited", text: "See the exact passage, page and version each answer came from." },
  { icon: IconSearchOff, title: "No guessing", text: "If your documents don't say, you're told so instead of getting a made-up answer." },
  { icon: IconLayers, title: "Always the latest version", text: "Upload a new version and answers switch to it automatically." },
  { icon: IconShield, title: "Private and deletable", text: "Only you can search your files, and deleting one removes it completely." },
];

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signup = mode === "signup";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/auth/${mode}`, { method: "POST", body: JSON.stringify({ email, password }) });
      router.replace("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  const input =
    "mt-1.5 w-full rounded-xl border border-ink-200 bg-white px-3.5 py-2.5 text-[15px] outline-none transition placeholder:text-ink-300 focus:border-accent-500 focus:ring-4 focus:ring-accent-100";

  return (
    <div className="flex min-h-full">
      {/* Brand panel */}
      <section className="relative hidden w-[46%] overflow-hidden bg-ink-900 text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-40 -top-40 h-[34rem] w-[34rem] rounded-full border border-ink-700"
          style={{ boxShadow: "0 0 0 40px rgb(34 48 74 / 0.5), 0 0 0 80px rgb(34 48 74 / 0.3), 0 0 0 120px rgb(34 48 74 / 0.15)" }}
        />
        <div className="relative flex items-center gap-3">
          <Logo className="h-9 w-9" />
          <span className="text-lg font-semibold tracking-tight">ViralLens Docs</span>
        </div>
        <div className="relative max-w-md">
          <div className="mb-5 h-1 w-12 rounded-full bg-accent-500" />
          <h1 className="text-4xl font-semibold leading-tight tracking-tight">
            Ask your documents.
            <br />
            <span className="text-ink-300">Trust the answer.</span>
          </h1>
          <ul className="mt-10 space-y-5">
            {PROMISES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-800 text-lg text-accent-400 ring-1 ring-ink-700">
                  <Icon />
                </span>
                <div>
                  <p className="font-medium">{title}</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-ink-300">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-ink-400">PDF, Word, text, Markdown and CSV. Tables included.</p>
      </section>

      {/* Form */}
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="rise w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <Logo className="h-9 w-9" />
            <span className="text-lg font-semibold tracking-tight">ViralLens Docs</span>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight">{signup ? "Create your account" : "Welcome back"}</h2>
          <p className="mt-1.5 text-sm text-ink-500">
            {signup ? "Upload documents and get answers with sources in minutes." : "Sign in to continue to your documents."}
          </p>
          <form onSubmit={submit} className="mt-8 space-y-5">
            <label className="block">
              <span className="text-sm font-medium text-ink-700">Email</span>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={input}
              />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-ink-700">Password</span>
              <input
                type="password"
                required
                minLength={signup ? 8 : undefined}
                autoComplete={signup ? "new-password" : "current-password"}
                placeholder={signup ? "At least 8 characters" : "Your password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={input}
              />
            </label>
            {error && (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                {error}
              </p>
            )}
            <button
              disabled={busy}
              className="w-full rounded-xl bg-ink-900 py-2.5 font-medium text-white shadow-soft transition hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ink-200 disabled:opacity-50"
            >
              {busy ? "Please wait…" : signup ? "Create account" : "Sign in"}
            </button>
          </form>
          <p className="mt-8 text-center text-sm text-ink-500">
            {signup ? "Already have an account? " : "New here? "}
            <Link href={signup ? "/login" : "/signup"} className="font-medium text-accent-600 hover:text-accent-700">
              {signup ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
