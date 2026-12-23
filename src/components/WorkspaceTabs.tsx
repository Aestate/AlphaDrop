import { flushSync } from "react-dom";
import { t } from "../i18n";
import type { Workspace } from "../useWorkspace";

export function WorkspaceTabs({ ui }: { ui: Workspace }) {
  function switchTab(tab: Workspace["tab"]) {
    if (ui.running) return;
    if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      ui.setTab(tab);
      return;
    }
    const transition = document.startViewTransition(() => flushSync(() => ui.setTab(tab)));
    // Rapid switches can skip an in-flight snapshot. The tab update still runs.
    void transition.ready.catch(() => {});
  }
  return (
    <div className="workspace-navigation px-3 pt-3">
      <div
        role="tablist"
        aria-label={t("工作区")}
        className="workspace-tabs flex h-[34px] rounded-lg border border-[var(--line)] bg-[var(--canvas)] p-0.5"
      >
        {(["import", "library"] as const).map((tab) => (
          <button
            key={tab}
            role="tab"
            aria-selected={ui.tab === tab}
            disabled={ui.running}
            className={`flex-1 whitespace-nowrap rounded-md px-2 py-1.5 text-xs transition ${ui.tab === tab ? "bg-[var(--hover)] font-medium shadow-sm" : "muted"}`}
            onClick={() => switchTab(tab)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                const next =
                  e.currentTarget.nextElementSibling ??
                  e.currentTarget.previousElementSibling;
                (next as HTMLButtonElement).focus();
                (next as HTMLButtonElement).click();
              }
            }}
          >
            {tab === "import" ? t("导入") : t("查看")}
          </button>
        ))}
      </div>
    </div>
  );
}
