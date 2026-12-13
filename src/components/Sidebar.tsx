import { t } from "../i18n";
import { HardDrive } from "lucide-react";
import { useMemo } from "react";
import type { Workspace } from "../useWorkspace";
import { size, cardName } from "../types";
import { CheckBox, Toggle } from "./Controls";
import { SortMenu, useSort } from "./SortMenu";

export function Sidebar({ ui }: { ui: Workspace }) {
  const disabled = ui.running || ui.saving;
  const [sort, setSort] = useSort("import-dates");
  const days = useMemo(
    () =>
      [...ui.groups].sort((a, b) => {
        const newestFirst = b.date.localeCompare(a.date);
        if (sort === "asc") return -newestFirst;
        if (sort === "count")
          return b.items.length - a.items.length || newestFirst;
        if (sort === "size") return b.bytes - a.bytes || newestFirst;
        return newestFirst;
      }),
    [sort, ui.groups],
  );
  return (
    <aside className="sidebar flex shrink-0 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
        <div className="section-label mb-3 flex items-center justify-between">
          <span>{t("来源")}</span>
          <span>{ui.cards.length}</span>
        </div>
        <div className="flex flex-col gap-2">
          {ui.cards.map((card) => {
            const selected = ui.selected.includes(card.id),
              stats = ui.cardStats.get(card.id),
              used = Math.max(0, card.total - card.free);
            return (
              <div
                className={`source-card ${selected ? "selected" : ""}`}
                key={card.id}
              >
                <div className="flex items-center gap-2">
                  <CheckBox
                    checked={selected}
                    onChange={() => ui.toggleCard(card.id)}
                    label={t("选择 {name}", { name: cardName(card) })}
                    disabled={disabled}
                  />
                  <HardDrive size={15} className="muted shrink-0" />
                  <button
                    className="min-w-0 flex-1 truncate text-left font-medium"
                    title={card.root}
                    disabled={disabled}
                    onClick={() => ui.toggleCard(card.id)}
                  >
                    {cardName(card)}
                    {!card.id.startsWith("local:") && card.label && (
                      <span className="muted ml-2">
                        {card.label === "Sony 存储卡"
                          ? t("Sony 存储卡")
                          : card.label}
                      </span>
                    )}
                  </button>
                  <span
                    className="capacity-text"
                    title={t("已用 {used} / {total}", {
                      used: size(used),
                      total: size(card.total),
                    })}
                  >
                    {card.total
                      ? `${Math.round((used / card.total) * 100)}%`
                      : t("目录")}
                  </span>
                </div>
                <div className="source-meta mt-2 flex items-center justify-between gap-2">
                  <span>
                    {stats
                      ? [
                          stats.photos > 0 &&
                            t("{n} 照片", { n: stats.photos }),
                          stats.videos > 0 &&
                            t("{n} 视频", { n: stats.videos }),
                        ]
                          .filter(Boolean)
                          .join(" · ") || t("无媒体")
                      : card.total
                        ? size(used) + " / " + size(card.total)
                        : t("本地目录")}
                  </span>
                  {ui.deleteOn && (
                    <div className="flex items-center gap-1.5">
                      <span>
                        {ui.clean.includes(card.id) ? t("清理") : t("保留")}
                      </span>
                      <Toggle
                        checked={ui.clean.includes(card.id)}
                        onChange={() => ui.toggleClean(card.id)}
                        disabled={disabled || !selected || !ui.deleteOn}
                        label={t("清理 {name}", { name: cardName(card) })}
                      />
                    </div>
                  )}
                </div>
                <div className="capacity-track">
                  <i
                    style={{
                      width: `${card.total ? Math.min(100, (used / card.total) * 100) : 0}%`,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
        {ui.groups.length > 0 && (
          <section className="mt-6">
            <div className="section-label mb-3 flex items-center justify-between">
              <span>{t("拍摄日期")}</span>
              <div className="flex items-center gap-2">
                <button
                  disabled={disabled}
                  onClick={() => ui.setDates(ui.groups.map((d) => d.date))}
                >
                  {t("全选")}
                </button>
                <button
                  disabled={disabled}
                  onClick={() =>
                    ui.setDates(
                      ui.groups
                        .filter((d) => !ui.dates.includes(d.date))
                        .map((d) => d.date),
                    )
                  }
                >
                  {t("反选")}
                </button>
                <SortMenu
                  label={t("拍摄日期排序")}
                  kind="date"
                  value={sort}
                  choose={setSort}
                />
              </div>
            </div>
            <div className="flex flex-col gap-0.5">
              {days.map((day) => (
                <div
                  key={day.date}
                  className={`date-option flex items-center gap-2 ${ui.dates.includes(day.date) ? "selected" : ""}`}
                >
                  <CheckBox
                    checked={ui.dates.includes(day.date)}
                    label={t("选择 {name}", { name: day.date })}
                    disabled={disabled}
                    onChange={(on) =>
                      ui.setDates(
                        on
                          ? [...ui.dates, day.date]
                          : ui.dates.filter((d) => d !== day.date),
                      )
                    }
                  />
                  <button
                    disabled={disabled}
                    className="flex flex-1 items-center justify-between gap-2"
                    onClick={() =>
                      ui.setDates(
                        ui.dates.includes(day.date)
                          ? ui.dates.filter((d) => d !== day.date)
                          : [...ui.dates, day.date],
                      )
                    }
                  >
                    <span>{day.date}</span>
                    <span className="muted tabular-nums">
                      {day.items.length}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      <div className="sidebar-bottom shrink-0 p-3">
        <input
          type="text"
          aria-label={t("拍摄备注")}
          placeholder={t("拍摄备注（可选，如：西湖约拍）")}
          className="shoot-note mb-2 w-full rounded-lg border border-[var(--line)] bg-[var(--canvas)] px-2.5 py-2 text-xs"
          disabled={disabled}
          maxLength={64}
          value={ui.note}
          onChange={(e) => ui.setNote(e.currentTarget.value)}
        />
        <button
          className="button subtle w-full"
          disabled={disabled}
          onClick={ui.addLocal}
        >
          <span aria-hidden="true">+</span> {t("打开本地目录")}
        </button>
      </div>
    </aside>
  );
}
