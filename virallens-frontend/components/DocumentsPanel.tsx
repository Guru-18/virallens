"use client";

import { useRef, useState } from "react";
import { api, ApiError, type DocFamily } from "@/lib/api";
import { IconCheck, IconChevron, IconLayers, IconSearch, IconSparkle, IconTrash, IconUpload, IconX } from "./icons";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.csv";

type Pending = { file: File; familyId: string; existing: string };
type Upload = { key: number; name: string };
type Tab = "overview" | "ask" | "versions";

const fmtSize = (b: number) =>
  b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;

function fmtWhen(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function FileBadge({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  const [label, cls] =
    ext === "pdf"
      ? ["PDF", "bg-red-50 text-red-600 ring-red-100"]
      : ext === "docx"
        ? ["DOC", "bg-blue-50 text-blue-600 ring-blue-100"]
        : ext === "csv"
          ? ["CSV", "bg-emerald-50 text-emerald-700 ring-emerald-100"]
          : ext === "md" || ext === "markdown"
            ? ["MD", "bg-violet-50 text-violet-600 ring-violet-100"]
            : ["TXT", "bg-ink-50 text-ink-500 ring-ink-100"];
  const dims = size === "sm" ? "h-8 w-8 text-[9px]" : "h-10 w-10 text-[10px]";
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-lg font-bold tracking-wide ring-1 ${dims} ${cls}`}>
      {label}
    </span>
  );
}

function StatusPill({ d }: { d: DocFamily }) {
  if (d.pending?.status === "processing" && !d.current)
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-600" />
        Indexing
      </span>
    );
  if (d.current)
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        Ready
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700">
      <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
      Failed
    </span>
  );
}

function Progress() {
  return (
    <span className="relative block h-1 w-full overflow-hidden rounded-full bg-blue-100">
      <span className="indeterminate absolute inset-y-0 w-1/3 rounded-full bg-blue-500" />
    </span>
  );
}

export function DocumentsPanel({
  docs,
  refresh,
  scope,
  setScope,
  onAsk,
}: {
  docs: DocFamily[];
  refresh: () => Promise<void>;
  scope: string[];
  setScope: (s: string[]) => void;
  onAsk: (q: string, only?: string[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const uploadKey = useRef(0);
  const [replaceTarget, setReplaceTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [sameName, setSameName] = useState<Pending | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [moreSummary, setMoreSummary] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [filter, setFilter] = useState("");

  async function send(file: File, opts: { replaces?: string; asNew?: boolean } = {}) {
    const fd = new FormData();
    fd.append("file", file);
    if (opts.replaces) fd.append("replaces", opts.replaces);
    if (opts.asNew) fd.append("asNew", "true");
    const key = ++uploadKey.current;
    setUploads((u) => [...u, { key, name: file.name }]);
    try {
      await api("/api/documents", { method: "POST", body: fd });
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.data.code === "same_name") {
        setSameName({ file, familyId: String(err.data.familyId), existing: err.message });
      } else {
        setError(`${file.name}: ${err instanceof Error ? err.message : "Upload failed."}`);
      }
    } finally {
      setUploads((u) => u.filter((x) => x.key !== key));
    }
  }

  function onFiles(files: FileList | null) {
    setError(null);
    Array.from(files ?? []).forEach((f) => void send(f));
  }

  async function remove(d: DocFamily) {
    setConfirmDelete(null);
    try {
      await api(`/api/documents/${d.familyId}`, { method: "DELETE" });
      setScope(scope.filter((s) => s !== d.familyId));
      if (open === d.familyId) setOpen(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  async function removeVersion(d: DocFamily, v: { id: string; version: number }) {
    const ok = window.confirm(
      `Delete version ${v.version} of "${d.filename}"?\n\nIts text and search index will be permanently removed, and answers that used it will be removed too.`,
    );
    if (!ok) return;
    try {
      await api(`/api/documents/${d.familyId}/versions/${v.id}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    }
  }

  function toggleOpen(id: string) {
    setConfirmDelete(null);
    setMoreSummary(false);
    setTab("overview");
    setOpen(open === id ? null : id);
  }

  const toggleScope = (id: string) => setScope(scope.includes(id) ? scope.filter((s) => s !== id) : [...scope, id]);
  const ready = docs.filter((d) => d.current);
  const indexing = docs.filter((d) => d.pending?.status === "processing").length;
  const failed = docs.filter((d) => !d.current && d.pending?.status === "failed").length;
  const q = filter.trim().toLowerCase();
  const shown = q ? docs.filter((d) => d.filename.toLowerCase().includes(q)) : docs;

  const counts = [
    ready.length && `${ready.length} ready`,
    indexing && `${indexing} indexing`,
    failed && `${failed} failed`,
  ].filter(Boolean);

  return (
    <aside
      className="relative flex h-full flex-col"
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        onFiles(e.dataTransfer.files);
      }}
    >
      {/* Whole-panel drop target */}
      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-accent-500 bg-accent-50 text-accent-700 shadow-lift">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-500 text-2xl text-white shadow-lift">
            <IconUpload />
          </span>
          <p className="mt-3 text-sm font-semibold">Drop to upload</p>
          <p className="mt-0.5 text-xs text-accent-600">PDF, Word, TXT, Markdown or CSV</p>
        </div>
      )}

      {/* Header */}
      <div className="border-b border-ink-100 px-5 pt-5 pb-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-ink-900">Documents</h2>
            <p className="mt-0.5 text-xs text-ink-400">{counts.length ? counts.join(" · ") : "Nothing uploaded yet"}</p>
          </div>
          <button
            onClick={() => input.current?.click()}
            className="flex items-center gap-1.5 rounded-lg bg-ink-900 px-3 py-1.5 text-xs font-medium text-white shadow-soft transition hover:bg-ink-800"
          >
            <IconUpload /> Upload
          </button>
        </div>

        {ready.length > 0 && (
          <div
            className={`mt-4 flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs ${
              scope.length ? "bg-accent-50 text-accent-800 ring-1 ring-accent-200" : "bg-ink-50 text-ink-500"
            }`}
          >
            <IconSearch className={`shrink-0 text-sm ${scope.length ? "text-accent-600" : "text-ink-400"}`} />
            <p className="flex-1 leading-snug">
              {scope.length ? (
                <>
                  Answers use <b className="font-semibold">{scope.length}</b> of {ready.length} documents
                </>
              ) : ready.length > 1 ? (
                <>Answers search all {ready.length} documents. Tick some to focus.</>
              ) : (
                <>Answers search this document.</>
              )}
            </p>
            {scope.length > 0 && (
              <button onClick={() => setScope([])} className="font-medium text-accent-700 hover:text-accent-800">
                Reset
              </button>
            )}
          </div>
        )}

        {docs.length > 4 && (
          <label className="mt-3 flex items-center gap-2 rounded-xl border border-ink-100 bg-white px-3 py-2 text-sm focus-within:border-accent-400 focus-within:ring-4 focus-within:ring-accent-100">
            <IconSearch className="text-ink-300" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by name"
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-300"
            />
            {filter && (
              <button onClick={() => setFilter("")} className="text-ink-300 hover:text-ink-600" title="Clear">
                <IconX />
              </button>
            )}
          </label>
        )}
      </div>

      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={versionInput}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && replaceTarget) {
            setError(null);
            void send(f, { replaces: replaceTarget });
          }
          e.target.value = "";
        }}
      />

      <div className="scroll-thin flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
        {error && (
          <div role="alert" className="rise flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700">
            <p className="flex-1 leading-relaxed">{error}</p>
            <button className="text-red-400 hover:text-red-700" onClick={() => setError(null)} title="Dismiss">
              <IconX />
            </button>
          </div>
        )}

        {sameName && (
          <div className="rise rounded-2xl border border-accent-200 bg-white p-4 text-sm shadow-lift">
            <div className="flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-50 text-accent-600">
                <IconLayers />
              </span>
              <div className="min-w-0">
                <p className="font-medium text-ink-900">{sameName.existing}</p>
                <p className="mt-1 text-xs leading-relaxed text-ink-500">
                  Is “{sameName.file.name}” a newer version of it? Answers will then only use the new version.
                </p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 pl-11">
              <button
                className="rounded-lg bg-ink-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-ink-800"
                onClick={() => {
                  void send(sameName.file, { replaces: sameName.familyId });
                  setSameName(null);
                }}
              >
                Yes, replace it
              </button>
              <button
                className="rounded-lg border border-ink-200 px-3 py-1.5 text-xs font-medium text-ink-700 hover:bg-ink-50"
                onClick={() => {
                  void send(sameName.file, { asNew: true });
                  setSameName(null);
                }}
              >
                No, keep both
              </button>
              <button className="px-2 py-1.5 text-xs text-ink-400 hover:text-ink-700" onClick={() => setSameName(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {uploads.map((u) => (
          <div key={u.key} className="rise flex items-center gap-3 rounded-2xl border border-ink-100 bg-white p-3">
            <FileBadge name={u.name} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-ink-800">{u.name}</p>
              <div className="mt-1.5">
                <Progress />
              </div>
            </div>
            <span className="text-[11px] text-ink-400">Uploading</span>
          </div>
        ))}

        {docs.length === 0 && uploads.length === 0 && (
          <button
            onClick={() => input.current?.click()}
            className="group flex w-full flex-col items-center rounded-2xl border-2 border-dashed border-ink-200 px-6 py-10 text-center transition hover:border-accent-400 hover:bg-accent-50/40"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-ink-50 text-2xl text-ink-400 transition group-hover:bg-accent-100 group-hover:text-accent-600">
              <IconUpload />
            </span>
            <span className="mt-4 text-sm font-semibold text-ink-900">Add your first document</span>
            <span className="mt-1 text-xs leading-relaxed text-ink-400">
              Drop files anywhere in this panel, or click to browse.
              <br />
              PDF, Word, TXT, Markdown or CSV, up to 25 MB.
            </span>
          </button>
        )}

        {docs.length > 0 && shown.length === 0 && (
          <p className="px-2 pt-4 text-center text-xs text-ink-400">No documents match “{filter}”.</p>
        )}

        {shown.map((d) => {
          const cur = d.current;
          const pend = d.pending;
          const meta = cur ?? pend;
          const expanded = open === d.familyId;
          const selected = scope.includes(d.familyId);
          const questions = cur?.summary?.suggested_questions ?? [];
          return (
            <div
              key={d.familyId}
              className={`overflow-hidden rounded-2xl border bg-white text-sm transition ${
                selected ? "border-accent-300 ring-2 ring-accent-100" : expanded ? "border-ink-200" : "border-ink-100 hover:border-ink-200"
              } ${expanded ? "shadow-soft" : ""}`}
            >
              {/* Card head */}
              <div className="flex items-center gap-3 p-3">
                <FileBadge name={d.filename} />
                <button className="min-w-0 flex-1 text-left" onClick={() => toggleOpen(d.familyId)}>
                  <p className="truncate font-medium text-ink-900" title={d.filename}>
                    {d.filename}
                  </p>
                  <div className="mt-1 flex items-center gap-2">
                    <StatusPill d={d} />
                    {meta && (
                      <span className="truncate text-[11px] text-ink-400">
                        {cur?.pageCount != null && `${cur.pageCount} ${cur.paged ? "page" : "section"}${cur.pageCount === 1 ? "" : "s"} · `}
                        {fmtSize(meta.sizeBytes)}
                        {d.versions.length > 1 && ` · v${(cur ?? meta).version}`}
                      </span>
                    )}
                  </div>
                </button>
                {cur && (
                  <button
                    onClick={() => toggleScope(d.familyId)}
                    title={selected ? "Stop focusing on this document" : "Focus answers on this document"}
                    aria-pressed={selected}
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs transition ${
                      selected ? "border-accent-500 bg-accent-500 text-white" : "border-ink-200 text-transparent hover:border-accent-400 hover:text-accent-300"
                    }`}
                  >
                    <IconCheck />
                  </button>
                )}
                <button
                  onClick={() => toggleOpen(d.familyId)}
                  className="rounded-md p-0.5 text-ink-300 transition hover:bg-ink-50 hover:text-ink-600"
                  title={expanded ? "Hide details" : "Show details"}
                >
                  <IconChevron className={`transition ${expanded ? "rotate-90" : ""}`} />
                </button>
              </div>

              {/* Status messages */}
              {(pend || (cur?.warnings?.length ?? 0) > 0) && (
                <div className="space-y-1.5 px-3 pb-3">
                  {pend?.status === "processing" && (
                    <div className="rounded-xl bg-blue-50/70 px-3 py-2">
                      <Progress />
                      <p className="mt-1.5 text-[11px] leading-relaxed text-blue-700">
                        {cur
                          ? `Indexing v${pend.version}. Answers use v${cur.version} until it's ready.`
                          : "Reading and indexing. Large PDFs can take a few minutes."}
                      </p>
                    </div>
                  )}
                  {pend?.status === "failed" && (
                    <p className="rounded-xl bg-red-50 px-3 py-2 text-[11px] leading-relaxed text-red-700">
                      v{pend.version} failed: {pend.error}
                      {cur && ` Answers still use v${cur.version}.`}
                    </p>
                  )}
                  {cur?.warnings?.map((w, i) => (
                    <p key={i} className="rounded-xl bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
                      {w}
                    </p>
                  ))}
                </div>
              )}

              {/* Details */}
              {expanded && (
                <div className="rise border-t border-ink-100">
                  <div className="flex gap-1 px-3 pt-2.5" role="tablist">
                    {(
                      [
                        ["overview", "Overview"],
                        ["ask", `Ask${questions.length ? ` · ${questions.length}` : ""}`],
                        ["versions", `Versions · ${d.versions.length}`],
                      ] as [Tab, string][]
                    ).map(([t, label]) => (
                      <button
                        key={t}
                        role="tab"
                        aria-selected={tab === t}
                        onClick={() => setTab(t)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                          tab === t ? "bg-ink-900 text-white" : "text-ink-500 hover:bg-ink-50 hover:text-ink-800"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="px-3.5 py-3.5">
                    {tab === "overview" && (
                      <div className="space-y-3.5">
                        {cur?.summary ? (
                          <div>
                            <p className={`text-[13px] leading-relaxed text-ink-600 ${moreSummary ? "" : "line-clamp-4"}`}>
                              {cur.summary.summary}
                            </p>
                            {cur.summary.summary.length > 220 && (
                              <button
                                onClick={() => setMoreSummary(!moreSummary)}
                                className="mt-1 text-xs font-medium text-accent-600 hover:text-accent-700"
                              >
                                {moreSummary ? "Show less" : "Read more"}
                              </button>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs text-ink-400">{cur ? "No summary available." : "Available once indexing finishes."}</p>
                        )}
                        {(cur?.summary?.topics.length ?? 0) > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {cur!.summary!.topics.map((t) => (
                              <span key={t} className="rounded-full bg-ink-50 px-2.5 py-1 text-[11px] text-ink-600 ring-1 ring-ink-100">
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                        {cur && (
                          <dl className="grid grid-cols-3 gap-2">
                            {[
                              [cur.paged ? "Pages" : "Sections", String(cur.pageCount ?? "–")],
                              ["Passages", String(cur.chunkCount ?? "–")],
                              ["Size", fmtSize(cur.sizeBytes)],
                            ].map(([k, v]) => (
                              <div key={k} className="rounded-xl bg-ink-50 px-2.5 py-2">
                                <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-400">{k}</dt>
                                <dd className="mt-0.5 text-sm font-semibold text-ink-800">{v}</dd>
                              </div>
                            ))}
                          </dl>
                        )}
                        {cur && (
                          <p className="text-[11px] text-ink-400">
                            Version {cur.version} · indexed {fmtWhen(cur.readyAt ?? cur.createdAt)}
                          </p>
                        )}
                      </div>
                    )}

                    {tab === "ask" &&
                      (questions.length ? (
                        <ul className="space-y-1.5">
                          {questions.map((qq) => (
                            <li key={qq}>
                              <button
                                className="group flex w-full items-start gap-2 rounded-xl bg-ink-50 px-3 py-2 text-left text-[13px] leading-snug text-ink-700 transition hover:bg-accent-50 hover:text-accent-800"
                                onClick={() => {
                                  setScope([d.familyId]);
                                  onAsk(qq, [d.familyId]);
                                }}
                              >
                                <IconSparkle className="mt-0.5 shrink-0 text-accent-500" />
                                <span className="flex-1">{qq}</span>
                                <IconChevron className="mt-0.5 shrink-0 text-ink-300 transition group-hover:translate-x-0.5 group-hover:text-accent-500" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-ink-400">Suggested questions appear once the document is indexed.</p>
                      ))}

                    {tab === "versions" && (
                      <ol className="relative space-y-3 pl-5 before:absolute before:top-1.5 before:bottom-1.5 before:left-[5px] before:w-px before:bg-ink-100">
                        {d.versions.map((v) => {
                          const tone =
                            v.status === "ready"
                              ? ["bg-emerald-500 ring-emerald-100", "bg-emerald-50 text-emerald-700", "In use"]
                              : v.status === "processing"
                                ? ["bg-blue-500 ring-blue-100", "bg-blue-50 text-blue-700", "Indexing"]
                                : v.status === "failed"
                                  ? ["bg-red-500 ring-red-100", "bg-red-50 text-red-700", "Failed"]
                                  : ["bg-ink-300 ring-ink-100", "bg-ink-50 text-ink-500", "Replaced"];
                          const removable = v.status === "superseded" || v.status === "failed";
                          return (
                            <li key={v.id} className="group relative flex items-center gap-2 text-xs">
                              <span className={`absolute top-1/2 -left-5 h-[11px] w-[11px] -translate-y-1/2 rounded-full ring-4 ${tone[0]}`} />
                              <span className="font-semibold text-ink-800">v{v.version}</span>
                              <span className="flex-1 truncate text-ink-400">{fmtWhen(v.createdAt)}</span>
                              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tone[1]}`}>{tone[2]}</span>
                              {removable && (
                                <button
                                  onClick={() => void removeVersion(d, v)}
                                  title={`Delete version ${v.version}`}
                                  className="rounded-md p-1 text-ink-300 opacity-0 transition group-hover:opacity-100 hover:bg-red-50 hover:text-red-600 focus:opacity-100"
                                >
                                  <IconTrash />
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </div>

                  {/* Actions */}
                  {confirmDelete === d.familyId ? (
                    <div className="rise border-t border-red-100 bg-red-50/70 px-3.5 py-3">
                      <p className="text-xs font-medium text-red-800">Delete “{d.filename}” permanently?</p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-red-700">
                        All versions, their search index and any chat answers that used it will be removed.
                      </p>
                      <div className="mt-2.5 flex gap-2">
                        <button
                          onClick={() => void remove(d)}
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                        >
                          Delete
                        </button>
                        <button
                          onClick={() => setConfirmDelete(null)}
                          className="rounded-lg px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-2 border-t border-ink-100 bg-ink-50/50 px-3 py-2.5">
                      <button
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-xs font-medium text-ink-700 transition hover:border-ink-300"
                        onClick={() => {
                          setReplaceTarget(d.familyId);
                          versionInput.current?.click();
                        }}
                      >
                        <IconUpload /> Upload new version
                      </button>
                      <button
                        className="flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50"
                        onClick={() => setConfirmDelete(d.familyId)}
                      >
                        <IconTrash /> Delete
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {docs.length > 0 && (
          <button
            onClick={() => input.current?.click()}
            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-ink-200 py-3 text-xs text-ink-400 transition hover:border-accent-400 hover:text-accent-600"
          >
            <IconUpload /> Drop files here or click to add more
          </button>
        )}
      </div>
    </aside>
  );
}
