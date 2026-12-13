import { t, translateError } from "../i18n";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Run } from "../types";
import { displayPath } from "../sourceDetails";
const labels: Record<string, string> = {
  written: "写入",
  existing: "跳过",
  deleted: "已清理",
  protected: "已保护",
  warnings: "提示",
};
export const reportLabel = (key: string) => t(labels[key] || key);

export function Report({ run }: { run: Run }) {
  const [expanded, setExpanded] = useState<string[]>([]);
  return (
    <div className="space-y-2">
      {Object.entries(run.outcome).map(
        ([key, values]) =>
          values.length > 0 && (
            <details
              key={key}
              className="group rounded-lg border border-[var(--line)] bg-[var(--canvas)]"
            >
              <summary
                onClick={() =>
                  setExpanded((old) =>
                    old.includes(key) ? old : [...old, key],
                  )
                }
                className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--primary)]"
              >
                <ChevronRight
                  size={13}
                  className="transition group-open:rotate-90"
                />
                <span>{reportLabel(key)}</span>
                <span className="ml-auto tabular-nums text-[var(--muted)]">
                  {values.length}
                </span>
              </summary>
              <div className="space-y-2 border-t border-[var(--line)] px-4 py-3">
                {expanded.includes(key) &&
                  values.map((line, index) => (
                    <p
                      key={index}
                      className="break-all font-mono text-[11px] leading-relaxed text-[var(--muted)]"
                    >
                      {key === "warnings"
                        ? translateError(line)
                        : displayPath(line)}
                    </p>
                  ))}
              </div>
            </details>
          ),
      )}
    </div>
  );
}
