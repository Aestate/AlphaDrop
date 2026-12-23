import { useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { t } from "../i18n";
import { remainingSeconds } from "../remaining";

export function estimateLabel(seconds: number | null) {
  if (seconds === null) return t("正在估算时间…");
  if (seconds <= 0) return "";
  if (seconds < 60) return t("约剩 {n} 秒", { n: seconds });
  if (seconds >= 3600) return t("约剩 {h} 小时 {m} 分钟", {
    h: Math.floor(seconds / 3600), m: Math.floor(seconds / 60) % 60,
  });
  return t("约剩 {n} 分钟", { n: Math.ceil(seconds / 60) });
}

type Step = { done: number; total: number; name?: string };
export function TaskProgress({ label, done, total, name, start, rate, waiting }: Step & {
  label: string; start?: number; rate?: number | null; waiting?: string;
}) {
  const percent = done >= total ? 100 : Math.floor(100 * done / Math.max(1, total));
  const eta = waiting || estimateLabel(remainingSeconds(done, total, start === undefined ? 0 : performance.now() - start, rate));
  return (
    <div className="task-progress grid min-w-0 gap-1 text-xs tabular-nums" role="status">
      <div className="flex min-w-0 items-center gap-2">
        <span>{label}</span>
        <strong>{done}/{total}</strong>
        <span className="muted ml-auto">{eta}</span>
        <strong>{percent}%</strong>
      </div>
      <progress aria-label={label} className="h-2 w-full accent-[var(--brand)]" max={Math.max(1,total)} value={done} />
      {name && <span className="muted truncate" title={name}>{name}</span>}
    </div>
  );
}

export function useRemovalProgress() {
  const [step, setStep] = useState<Step & {start: number}>();
  async function track<T>(id: string, total: number, run: () => Promise<T>) {
    const start = performance.now();
    setStep({ done: 0, total, start });
    const stop = await listen<Step & {id: string}>("removal-progress", ({payload}) => {
      if (payload.id === id) setStep({ done: payload.done, total: payload.total, name: payload.name, start });
    });
    try {
      return await run();
    } finally {
      stop();
    }
  }
  return { step, track };
}
