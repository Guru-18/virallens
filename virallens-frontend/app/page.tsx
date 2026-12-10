"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnswerView } from "@/components/AnswerView";
import { IconChat, IconFile, IconLayers, IconLogout, IconPlus, IconQuote, IconSearchOff, IconSend, IconSparkle, IconTrash, IconX, Logo } from "@/components/icons";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { EffortPicker, LiveThinking } from "@/components/Reasoning";
import { api, ApiError, ask, type Conversation, type DocFamily, type Effort, type Message, type Stage, type User } from "@/lib/api";

type Streaming = { stage: Stage; text: string; thinking: string };

const EFFORT_KEY = "vl_effort";
// The composer only renders after sign-in on the client, so reading storage here can't cause a
// hydration mismatch.
const savedEffort = (): Effort => {
  if (typeof window === "undefined") return "medium";
  const v = window.localStorage.getItem(EFFORT_KEY);
  return v === "low" || v === "medium" || v === "high" ? v : "medium";
};

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [docs, setDocs] = useState<DocFamily[]>([]);
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const [question, setQuestion] = useState("");
  const [effort, setEffortState] = useState<Effort>(savedEffort);
  const setEffort = (e: Effort) => {
    setEffortState(e);
    window.localStorage.setItem(EFFORT_KEY, e);
  };
  const [scope, setScope] = useState<string[]>([]);
  const [panel, setPanel] = useState<"chat" | "docs">("chat");
  const [loadError, setLoadError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const onAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
      else throw err;
    },
    [router],
  );

  const loadDocs = useCallback(async () => {
    const r = await api<{ documents: DocFamily[] }>("/api/documents");
    setDocs(r.documents);
  }, []);
  const loadConvs = useCallback(async () => {
    const r = await api<{ conversations: Conversation[] }>("/api/conversations");
    setConvs(r.conversations);
  }, []);
  const openConv = useCallback(async (id: string) => {
    abortRef.current?.abort();
    setStreaming(null);
    setActive(id);
    setPanel("chat");
    const r = await api<{ messages: Message[] }>(`/api/conversations/${id}`);
    setMessages(r.messages);
  }, []);

  const boot = useCallback(() => {
    api<{ user: User }>("/api/auth/me")
      .then((r) => {
        setUser(r.user);
        return Promise.all([loadDocs(), loadConvs()]);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) return router.replace("/login");
        // Don't hang on "Loading…" when the API is down: say so and offer a retry.
        setLoadError(err instanceof Error ? err.message : "Something went wrong.");
      });
  }, [loadDocs, loadConvs, router]);

  useEffect(boot, [boot]);

  // Poll while any document is still processing.
  const processing = docs.some((d) => d.pending?.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => void loadDocs().catch(() => {}), 2500);
    return () => clearInterval(t);
  }, [processing, loadDocs]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streaming?.text]);

  // `only` limits this question to given documents (used by suggested questions, which set the
  // scope in the same click, before the new state is visible here).
  async function send(q: string, only?: string[]) {
    const text = q.trim();
    const docScope = only ?? scope;
    if (!text || streaming) return;
    setQuestion("");
    setPanel("chat");
    let convId = active;
    try {
      if (!convId) {
        const r = await api<{ conversation: Conversation }>("/api/conversations", { method: "POST" });
        convId = r.conversation.id;
        setActive(convId);
        setMessages([]);
      }
    } catch (err) {
      return onAuthError(err);
    }
    const optimistic: Message = {
      id: `tmp-${Date.now()}`,
      role: "user",
      kind: "question",
      content: { text, documents: docScope.length ? docScope : null },
      createdAt: new Date().toISOString(),
    };
    setMessages((m) => [...m, optimistic]);
    setStreaming({ stage: "searching", text: "", thinking: "" });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const id = convId;
    await ask(
      id,
      text,
      docScope.length ? docScope : undefined,
      effort,
      {
        status: (s) => setStreaming((cur) => ({ text: "", thinking: "", ...cur, stage: s.stage })),
        thinking: (d) => setStreaming((cur) => ({ stage: "answering", text: "", ...cur, thinking: (cur?.thinking ?? "") + d })),
        delta: (d) => setStreaming((cur) => ({ thinking: "", ...cur, stage: "answering", text: (cur?.text ?? "") + d })),
        done: (m) => {
          setStreaming(null);
          setMessages((ms) => [...ms, m]);
        },
        error: (m, msg) => {
          setStreaming(null);
          setMessages((ms) => [
            ...ms,
            m ?? {
              id: `err-${Date.now()}`,
              role: "assistant",
              kind: "error",
              content: { text: msg ?? "Something went wrong." },
              createdAt: new Date().toISOString(),
            },
          ]);
        },
      },
      ctrl.signal,
    );
    void loadConvs().catch(() => {});
  }

  async function deleteConv(id: string) {
    if (!window.confirm("Delete this conversation?")) return;
    await api(`/api/conversations/${id}`, { method: "DELETE" });
    if (active === id) newChat();
    await loadConvs();
  }

  function newChat() {
    abortRef.current?.abort();
    setStreaming(null);
    setActive(null);
    setMessages([]);
    setPanel("chat");
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  async function deleteAccount() {
    const ok = window.confirm(
      "Delete your account?\n\nAll your documents, their search index and all conversations will be permanently deleted.",
    );
    if (!ok) return;
    await api("/api/auth/account", { method: "DELETE" });
    router.replace("/signup");
  }

  async function refreshDocs() {
    await loadDocs();
    // Deleting a document can redact answers in the open conversation.
    if (active) {
      const r = await api<{ messages: Message[] }>(`/api/conversations/${active}`).catch(() => null);
      if (r && !streaming) setMessages(r.messages);
    }
  }

  if (!user) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-ink-500">
        <Logo className={`h-11 w-11 ${loadError ? "" : "animate-pulse"}`} />
        {loadError ? (
          <div className="rise flex max-w-sm flex-col items-center gap-3 text-center">
            <p className="text-red-700">{loadError}</p>
            <button
              onClick={() => {
                setLoadError(null);
                boot();
              }}
              className="rounded-xl bg-ink-900 px-4 py-2 font-medium text-white shadow-soft hover:bg-ink-800"
            >
              Try again
            </button>
          </div>
        ) : (
          <p>Loading your workspace…</p>
        )}
      </div>
    );
  }

  const hasReady = docs.some((d) => d.current);
  const scopedNames = docs.filter((d) => scope.includes(d.familyId)).map((d) => d.filename);
  // A few suggested questions from the documents' summaries, for the empty chat.
  const starters = docs
    .flatMap((d) => (d.current?.summary?.suggested_questions ?? []).slice(0, 2).map((q) => ({ q, familyId: d.familyId, filename: d.filename })))
    .slice(0, 4);
  const initials = user.email.slice(0, 2).toUpperCase();

  return (
    <div className="flex h-full flex-col lg:flex-row">
      {/* Conversations */}
      <nav className="hidden w-[17rem] shrink-0 flex-col bg-ink-900 text-ink-100 lg:flex">
        <div className="flex items-center gap-2.5 px-5 pt-5">
          <Logo className="h-8 w-8" />
          <p className="font-semibold tracking-tight text-white">ViralLens Docs</p>
        </div>
        <div className="px-4 pt-5">
          <button
            onClick={newChat}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent-500 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-accent-600"
          >
            <IconPlus className="text-base" /> New chat
          </button>
        </div>
        <p className="px-5 pt-6 pb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-400">Conversations</p>
        <ul className="scroll-dark flex-1 space-y-0.5 overflow-y-auto px-3 pb-3">
          {convs.length === 0 && <li className="px-2 py-1 text-xs text-ink-400">Your conversations will appear here.</li>}
          {convs.map((c) => (
            <li key={c.id} className="group relative">
              <button
                onClick={() => void openConv(c.id).catch(onAuthError)}
                className={`flex w-full min-w-0 items-center gap-2.5 rounded-lg py-2 pr-8 pl-2.5 text-left text-sm transition ${
                  active === c.id ? "bg-ink-800 text-white" : "text-ink-200 hover:bg-ink-800/60 hover:text-white"
                }`}
              >
                <IconChat className={`shrink-0 ${active === c.id ? "text-accent-400" : "text-ink-400"}`} />
                <span className="truncate">{c.title}</span>
              </button>
              <button
                onClick={() => void deleteConv(c.id)}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md p-1 text-ink-400 opacity-0 transition group-hover:opacity-100 hover:bg-ink-700 hover:text-red-300"
                title="Delete conversation"
              >
                <IconTrash />
              </button>
            </li>
          ))}
        </ul>
        <div className="border-t border-ink-800 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink-700 text-xs font-semibold text-white">
              {initials}
            </span>
            <p className="min-w-0 flex-1 truncate text-sm text-ink-200" title={user.email}>
              {user.email}
            </p>
            <button onClick={logout} title="Sign out" className="rounded-lg p-1.5 text-lg text-ink-400 hover:bg-ink-800 hover:text-white">
              <IconLogout />
            </button>
          </div>
          <button onClick={deleteAccount} className="mt-3 text-xs text-ink-400 transition hover:text-red-300">
            Delete account
          </button>
        </div>
      </nav>

      {/* Mobile header */}
      <div className="flex items-center gap-2 bg-ink-900 px-4 py-2.5 text-white lg:hidden">
        <Logo className="h-7 w-7" />
        <p className="flex-1 font-semibold tracking-tight">ViralLens Docs</p>
        <button onClick={newChat} title="New chat" className="rounded-lg p-2 text-lg hover:bg-ink-800">
          <IconPlus />
        </button>
        <button
          onClick={() => setPanel(panel === "docs" ? "chat" : "docs")}
          className="flex items-center gap-1.5 rounded-lg bg-ink-800 px-2.5 py-1.5 text-xs font-medium"
        >
          {panel === "docs" ? (
            <>
              <IconChat /> Chat
            </>
          ) : (
            <>
              <IconFile /> Documents ({docs.length})
            </>
          )}
        </button>
        <button onClick={logout} title="Sign out" className="rounded-lg p-2 text-lg hover:bg-ink-800">
          <IconLogout />
        </button>
      </div>

      {/* Chat */}
      <main className={`min-h-0 flex-1 flex-col bg-ink-50 ${panel === "chat" ? "flex" : "hidden lg:flex"}`}>
        <div className="scroll-thin flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
            {messages.length === 0 && !streaming && (
              <div className="rise pt-10 text-center sm:pt-16">
                <Logo className="h-12 w-12 rounded-xl" />
                <h1 className="mt-5 text-2xl font-semibold tracking-tight text-ink-900 sm:text-3xl">Ask your documents</h1>
                <p className="mx-auto mt-2 max-w-md text-[15px] leading-relaxed text-balance text-ink-500">
                  Answers come only from your uploaded documents, with the exact passages quoted. If the answer isn&apos;t
                  in them, you&apos;ll be told so.
                </p>

                {starters.length > 0 ? (
                  <div className="mx-auto mt-8 grid max-w-2xl gap-2.5 text-left sm:grid-cols-2">
                    {starters.map((s) => (
                      <button
                        key={s.familyId + s.q}
                        onClick={() => {
                          setScope([s.familyId]);
                          void send(s.q, [s.familyId]);
                        }}
                        className="group rounded-2xl border border-ink-100 bg-white p-4 text-left shadow-soft transition hover:-translate-y-0.5 hover:border-accent-200 hover:shadow-lift"
                      >
                        <p className="text-sm leading-snug font-medium text-ink-800 group-hover:text-ink-900">{s.q}</p>
                        <p className="mt-2 flex items-center gap-1.5 truncate text-xs text-ink-400">
                          <IconSparkle className="shrink-0 text-accent-500" /> {s.filename}
                        </p>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="mx-auto mt-10 grid max-w-2xl gap-3 text-left sm:grid-cols-3">
                    {[
                      { icon: IconQuote, title: "Cited answers", text: "Every claim links to the passage it came from." },
                      { icon: IconSearchOff, title: "No guessing", text: "Says so when the documents don't cover it." },
                      { icon: IconLayers, title: "Latest version", text: "New uploads replace old versions in answers." },
                    ].map(({ icon: Icon, title, text }) => (
                      <div key={title} className="rounded-2xl border border-ink-100 bg-white p-4 shadow-soft">
                        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-50 text-accent-600">
                          <Icon />
                        </span>
                        <p className="mt-3 text-sm font-medium text-ink-900">{title}</p>
                        <p className="mt-1 text-xs leading-relaxed text-ink-500">{text}</p>
                      </div>
                    ))}
                  </div>
                )}

                {!hasReady && (
                  <button
                    onClick={() => setPanel("docs")}
                    className="mt-8 rounded-xl bg-ink-900 px-5 py-2.5 text-sm font-medium text-white shadow-soft lg:hidden"
                  >
                    Upload a document
                  </button>
                )}
              </div>
            )}
            <div className="space-y-6">
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="rise flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-ink-900 px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap text-white shadow-soft">
                      {m.content.text}
                    </div>
                  </div>
                ) : (
                  <div key={m.id} className="rise flex gap-3">
                    <Logo className="mt-1 hidden h-7 w-7 shrink-0 sm:inline-flex" />
                    <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-ink-100 bg-white px-5 py-4 shadow-soft">
                      <AnswerView message={m} />
                    </div>
                  </div>
                ),
              )}
              {streaming && (
                <div className="rise flex gap-3">
                  <Logo className="mt-1 hidden h-7 w-7 shrink-0 sm:inline-flex" />
                  <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-ink-100 bg-white px-5 py-4 shadow-soft">
                    {streaming.text ? (
                      <p className="caret text-[15px] leading-7 whitespace-pre-wrap text-ink-900">{streaming.text}</p>
                    ) : (
                      <>
                        <p className="flex items-center gap-2.5 text-sm text-ink-500">
                          <span className="flex gap-1">
                            <span className="dot h-1.5 w-1.5 rounded-full bg-accent-500" />
                            <span className="dot h-1.5 w-1.5 rounded-full bg-accent-500" />
                            <span className="dot h-1.5 w-1.5 rounded-full bg-accent-500" />
                          </span>
                          {streaming.stage === "searching"
                            ? "Searching your documents…"
                            : streaming.stage === "not_found"
                              ? "Checking what your documents do and don't cover…"
                              : streaming.thinking
                                ? "Thinking it through…"
                                : "Reading the passages…"}
                        </p>
                        {streaming.thinking && <LiveThinking text={streaming.thinking} />}
                      </>
                    )}
                  </div>
                </div>
              )}
              <div ref={bottom} />
            </div>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(question);
          }}
          className="px-4 pb-4 sm:px-6 sm:pb-5"
        >
          <div className="mx-auto max-w-3xl">
            {scopedNames.length > 0 && (
              <div className="mb-2 flex items-center gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-1.5 rounded-full bg-accent-50 py-1 pr-1 pl-2.5 text-accent-700 ring-1 ring-accent-200">
                  <span className="truncate">Searching only: {scopedNames.join(", ")}</span>
                  <button
                    type="button"
                    onClick={() => setScope([])}
                    title="Search all documents"
                    className="rounded-full p-0.5 hover:bg-accent-100"
                  >
                    <IconX />
                  </button>
                </span>
              </div>
            )}
            <div className="rounded-2xl border border-ink-200 bg-white p-2 shadow-lift transition focus-within:border-accent-400 focus-within:ring-4 focus-within:ring-accent-100">
              <textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send(question);
                  }
                }}
                rows={1}
                maxLength={4000}
                placeholder={hasReady ? "Ask a question about your documents…" : "Upload a document to get started"}
                className="field-sizing-content block max-h-40 min-h-10 w-full resize-none bg-transparent px-3 py-2 text-[15px] outline-none placeholder:text-ink-300"
              />
              <div className="flex items-center justify-between gap-2 pt-1 pl-1">
                <EffortPicker value={effort} onChange={setEffort} />
              <button
                disabled={!question.trim() || !!streaming}
                title="Ask"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-500 text-lg text-white transition hover:bg-accent-600 disabled:bg-ink-100 disabled:text-ink-300"
              >
                <IconSend />
              </button>
              </div>
            </div>
            <p className="mt-2 hidden text-center text-[11px] text-ink-400 sm:block">
              Answers come only from your documents · Enter to send, Shift + Enter for a new line
            </p>
          </div>
        </form>
      </main>

      {/* Documents */}
      <div
        className={`min-h-0 w-full shrink-0 border-l border-ink-100 bg-white lg:block lg:w-[23rem] ${
          panel === "docs" ? "flex-1" : "hidden"
        }`}
      >
        <DocumentsPanel
          docs={docs}
          refresh={refreshDocs}
          scope={scope}
          setScope={setScope}
          onAsk={(q, only) => void send(q, only)}
        />
      </div>
    </div>
  );
}
