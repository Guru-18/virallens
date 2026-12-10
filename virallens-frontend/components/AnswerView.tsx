"use client";

import { useState } from "react";
import type { Message, Source } from "@/lib/api";
import { IconAlert, IconFile, IconLock, IconSearchOff } from "./icons";
import { ReasoningDetails } from "./Reasoning";

const pageLabel = (s: Pick<Source, "paged" | "pageStart" | "pageEnd">) =>
  `${s.paged ? "p." : "section"} ${s.pageStart}${s.pageEnd !== s.pageStart ? `–${s.pageEnd}` : ""}`;

function Notice({
  tone,
  icon: Icon,
  title,
  children,
}: {
  tone: "neutral" | "red";
  icon: (p: React.SVGProps<SVGSVGElement>) => React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  const styles =
    tone === "red"
      ? { box: "border-red-200 bg-red-50", icon: "bg-red-100 text-red-600", title: "text-red-800", body: "text-red-700" }
      : { box: "border-ink-100 bg-ink-50", icon: "bg-white text-ink-500 ring-1 ring-ink-100", title: "text-ink-900", body: "text-ink-600" };
  return (
    <div className={`flex gap-3 rounded-xl border px-4 py-3.5 ${styles.box}`}>
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-base ${styles.icon}`}>
        <Icon />
      </span>
      <div className="min-w-0 text-sm">
        <p className={`font-medium ${styles.title}`}>{title}</p>
        <div className={`mt-0.5 leading-relaxed ${styles.body}`}>{children}</div>
      </div>
    </div>
  );
}

export function AnswerView({ message }: { message: Message }) {
  const { kind, content } = message;
  const [active, setActive] = useState<number | null>(null);

  if (kind === "redacted") {
    return (
      <Notice tone="neutral" icon={IconLock} title="Answer removed">
        {content.text}
      </Notice>
    );
  }
  if (kind === "error") {
    return (
      <Notice tone="red" icon={IconAlert} title="Something went wrong">
        {content.text}
      </Notice>
    );
  }
  if (kind === "no_answer") {
    return (
      <>
        <Notice tone="neutral" icon={IconSearchOff} title="Not found in your documents">
          <p className="whitespace-pre-wrap">{content.text}</p>
          {content.searchedFor && (
            <p className="mt-2 text-xs text-ink-400">
              Searched for: <span className="text-ink-500">“{content.searchedFor}”</span>
            </p>
          )}
        </Notice>
        <ReasoningDetails effort={content.effort} reasoning={content.reasoning} />
      </>
    );
  }

  const sources = content.sources ?? [];
  const segments = content.segments ?? [{ text: content.text, cites: [] }];

  return (
    <div>
      {content.uncited && (
        <p className="mb-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-900">
          <IconAlert className="mt-px shrink-0 text-sm text-amber-600" />
          This reply cites no passage from your documents. Don&apos;t rely on it without checking the source yourself.
        </p>
      )}
      <div className="text-[15px] leading-7 whitespace-pre-wrap text-ink-900">
        {segments.map((seg, i) => (
          <span key={i}>
            <span
              className={
                seg.cites.some((c) => c === active) ? "rounded bg-accent-100 box-decoration-clone px-0.5 transition-colors" : undefined
              }
            >
              {seg.text}
            </span>
            {seg.cites.map((n) => (
              <button
                key={n}
                onClick={() => setActive(active === n ? null : n)}
                className={`mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-1.5 items-center justify-center rounded-full px-1 align-baseline text-[10px] font-semibold transition ${
                  active === n
                    ? "bg-accent-500 text-white shadow-sm"
                    : "bg-accent-50 text-accent-700 ring-1 ring-accent-200 hover:bg-accent-100"
                }`}
                title={`Show source ${n}`}
              >
                {n}
              </button>
            ))}
          </span>
        ))}
      </div>

      {sources.length > 0 && (
        <div className="mt-5 border-t border-ink-100 pt-4">
          <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-400">
            Sources · {sources.length}
          </p>
          <div className="space-y-2">
            {sources.map((s) => {
              const open = active === s.n || sources.length <= 2;
              return (
                <button
                  key={s.n}
                  onClick={() => setActive(active === s.n ? null : s.n)}
                  className={`block w-full rounded-xl border px-3.5 py-3 text-left text-sm transition ${
                    active === s.n
                      ? "border-accent-400 bg-accent-50/40 shadow-soft"
                      : "border-ink-100 bg-white hover:border-ink-200 hover:shadow-soft"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-semibold ${
                        active === s.n ? "bg-accent-500 text-white" : "bg-ink-900 text-white"
                      }`}
                    >
                      {s.n}
                    </span>
                    <IconFile className="text-ink-400" />
                    <span className="min-w-0 truncate font-medium text-ink-900">{s.filename}</span>
                    <span className="rounded-md bg-ink-50 px-1.5 py-0.5 text-[11px] font-medium text-ink-500">{pageLabel(s)}</span>
                    <span className="rounded-md bg-ink-50 px-1.5 py-0.5 text-[11px] font-medium text-ink-500">v{s.version}</span>
                    {s.superseded && (
                      <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                        Older version, may be out of date
                      </span>
                    )}
                  </div>
                  {open &&
                    s.quotes.map((q, i) => (
                      <blockquote
                        key={i}
                        className="mt-2.5 rounded-lg border-l-[3px] border-accent-400 bg-ink-50/70 py-2 pr-3 pl-3 text-[13px] leading-relaxed whitespace-pre-wrap text-ink-700"
                      >
                        {q}
                      </blockquote>
                    ))}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <ReasoningDetails effort={content.effort} reasoning={content.reasoning} />
    </div>
  );
}
