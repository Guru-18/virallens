"use client";

import type { Effort } from "@/lib/api";
import { IconBolt, IconBrain, IconChevron, IconScale } from "./icons";

export const EFFORTS: { value: Effort; label: string; hint: string; icon: typeof IconBolt }[] = [
  { value: "low", label: "Quick", hint: "Fastest. Good for simple look-ups.", icon: IconBolt },
  { value: "medium", label: "Balanced", hint: "Careful reading at normal speed.", icon: IconScale },
  {
    value: "high",
    label: "Thorough",
    hint: "Reads more passages and reasons longer. Best for tables, comparisons and calculations.",
    icon: IconBrain,
  },
];

export const effortLabel = (e?: Effort) => EFFORTS.find((x) => x.value === e)?.label;

/** Segmented control for how hard Claude should think. */
export function EffortPicker({ value, onChange }: { value: Effort; onChange: (e: Effort) => void }) {
  return (
    <div role="radiogroup" aria-label="Reasoning level" className="flex items-center gap-0.5 rounded-xl bg-ink-50 p-0.5 ring-1 ring-ink-100">
      {EFFORTS.map(({ value: v, label, hint, icon: Icon }) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          title={`${label}: ${hint}`}
          onClick={() => onChange(v)}
          className={`flex items-center gap-1.5 rounded-[10px] px-2.5 py-1 text-xs font-medium transition ${
            value === v ? "bg-white text-ink-900 shadow-soft ring-1 ring-ink-100" : "text-ink-400 hover:text-ink-700"
          }`}
        >
          <Icon className={value === v ? "text-accent-500" : undefined} />
          {label}
        </button>
      ))}
    </div>
  );
}

/** Claude's reasoning summary while it is still thinking: the latest few lines, updating live. */
export function LiveThinking({ text }: { text: string }) {
  const tail = text.length > 600 ? "…" + text.slice(-600) : text;
  return (
    <div className="mt-3 rounded-xl border border-ink-100 bg-ink-50/70 px-3.5 py-2.5">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-400">
        <IconBrain className="text-accent-500" /> Reasoning
      </p>
      <p className="mt-1.5 max-h-32 overflow-hidden text-[13px] leading-relaxed whitespace-pre-wrap text-ink-500 [mask-image:linear-gradient(to_bottom,transparent,black_30%)]">
        {tail}
      </p>
    </div>
  );
}

/** Footer under a finished answer: the level used, and the reasoning summary behind a toggle. */
export function ReasoningDetails({ effort, reasoning }: { effort?: Effort; reasoning?: string }) {
  const label = effortLabel(effort);
  if (!label && !reasoning) return null;
  const Icon = EFFORTS.find((x) => x.value === effort)?.icon ?? IconBrain;
  return (
    <details className="group mt-4 border-t border-ink-100 pt-3 text-xs text-ink-400">
      <summary
        className={`flex list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden ${reasoning ? "cursor-pointer hover:text-ink-600" : ""}`}
      >
        <Icon className="text-accent-500" />
        {label && <span className="font-medium text-ink-500">{label}</span>}
        {reasoning && (
          <>
            <span>·</span>
            <span>
              <span className="group-open:hidden">Show reasoning</span>
              <span className="hidden group-open:inline">Hide reasoning</span>
            </span>
            <IconChevron className="transition group-open:rotate-90" />
          </>
        )}
      </summary>
      {reasoning && (
        <p className="mt-2.5 rounded-xl bg-ink-50 px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap text-ink-600">
          {reasoning}
        </p>
      )}
    </details>
  );
}
