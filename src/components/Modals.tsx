import { t, translateError } from "../i18n";
import { AlertTriangle, FolderOpen, LogOut, Check } from "lucide-react";
import { ImportHistory } from "./ImportHistory";
import { Report, reportLabel } from "./Report";
import { stamp, isViewable } from "../history";
import type { Run, Item, Media } from "../types";
import { baseName, cardName, statusLabel } from "../types";
import {
  cardsWithCopies,
  copyLabel,
  displayPath,
  isLocalSource,
  sourceCopies,
  sourceName,
} from "../sourceDetails";
import type { Workspace } from "../useWorkspace";
import { CheckBox } from "./Controls";
import { Modal } from "./ui/dialog";
import { SettingsModal } from "./SettingsModal";

const secondary =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-4 py-2.5 text-xs transition hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] disabled:opacity-40";
const primary =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--primary)] px-5 py-2.5 text-xs font-medium text-[var(--primary-fg)] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] disabled:opacity-40";
const isVideo = (path: string) =>
  /\.(mp4|mov|mts|m2ts|mxf|avi|mpg|mpeg|m4v)$/i.test(path);
function Plan({ items }: { items: Item[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="bg-[var(--canvas)] text-[10px] tracking-wide text-[var(--muted)]">
          <tr>
            <th className="px-4 py-3 font-medium">{t("来源")}</th>
            <th className="px-4 py-3 font-medium">{t("目标")}</th>
            <th className="whitespace-nowrap px-4 py-3 font-medium">
              {t("操作")}
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => (
            <tr key={index} className="border-t border-[var(--line)]">
              <td className="min-w-52 px-4 py-3">
                {item.sources.map((source) => (
                  <div
                    key={source.card + source.path}
                    className="break-all font-mono text-[11px] leading-5 text-[var(--muted)]"
                  >
                    {displayPath(source.path)}
                    {source.readonly && (
                      <span className="ml-2 font-sans">· {t("已保护")}</span>
                    )}
                  </div>
                ))}
              </td>
              <td className="min-w-52 break-all px-4 py-3 font-mono text-[11px] leading-5">
                {displayPath(item.target)}
              </td>
              <td className="whitespace-nowrap px-4 py-3 text-[var(--muted)]">
                {item.action === "exists" ? t("跳过") : t("写入")}
                {item.conflict && (
                  <span className="mt-1 block text-[10px] text-[var(--warn)]">
                    {t("重名已处理")}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!items.length && (
        <p className="p-10 text-center text-xs text-[var(--muted)]">
          {t("当前没有选中的文件")}
        </p>
      )}
    </div>
  );
}
function DeleteFiles({ files, ui }: { files: Media[]; ui: Workspace }) {
  if (!files.length) return null;
  return (
    <details className="my-3 text-xs">
      <summary className="cursor-pointer">
        {t("待删除文件 · {n}", { n: files.length })}
      </summary>
      <div className="max-h-44 overflow-auto">
        {files.map((file) => {
          const card = ui.cards.find((row) => row.id === file.card);
          return (
            <details key={file.path} className="mt-2">
              <summary className="cursor-pointer break-all font-medium">
                {file.name}
                {card && (
                  <span className="muted ml-2 font-normal">
                    {sourceName(card)}
                  </span>
                )}
              </summary>
              <p className="muted ml-4 mt-1 break-all font-mono">
                {displayPath(file.path)}
              </p>
            </details>
          );
        })}
      </div>
    </details>
  );
}
function DeleteCopies({ ui }: { ui: Workspace }) {
  const last = ui.modal === "last";
  const items = last ? ui.lastItems : ui.included;
  const byCard = new Map<string, Media[]>();
  for (const file of sourceCopies(
    items,
    ui.copyCards.map((card) => card.id),
  )) {
    const files = byCard.get(file.card) ?? [];
    files.push(file);
    byCard.set(file.card, files);
  }
  const cards = ui.copyCards.filter((card) => byCard.has(card.id));
  const files = ui.copyIds.flatMap((id) =>
    (byCard.get(id) ?? []).filter((file) => !file.readonly),
  );
  const chosen = [...new Set(files.map((file) => file.card))];
  const local = cards.some(isLocalSource);
  return (
    <Modal title={copyLabel(cards, last)} onClose={ui.closeModal}>
      <p className="mb-2 text-xs">
        {local ? t("核对一致后删除原文件。") : t("核对一致后删除卡内文件。")}
      </p>
      <p className="muted mb-5 break-all text-xs">
        {displayPath(ui.profile.root)}
      </p>
      {cards.map((card) => {
        const sources = byCard.get(card.id) ?? [];
        const count = sources.filter((s) => !s.readonly).length;
        return (
          <div
            key={card.id}
            className="flex items-center gap-3 border-t border-[var(--line)] py-3"
          >
            <CheckBox
              label={t("清理 {source}", { source: sourceName(card) })}
              checked={chosen.includes(card.id)}
              disabled={!count}
              onChange={(on) => ui.toggleCopyCard(card.id, on)}
            />
            <span className="min-w-0 flex-1 break-all">{sourceName(card)}</span>
            <span className="shrink-0 text-xs">
              {t("{n} 个文件", { n: count })}
              {sources.length > count &&
                " · " + t("{n} 个已保护", { n: sources.length - count })}
            </span>
          </div>
        );
      })}
      <DeleteFiles files={files} ui={ui} />
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <button className={secondary} onClick={ui.closeModal}>
          {t("取消")}
        </button>
        <button
          className="button primary danger"
          disabled={!files.length || ui.running || ui.saving}
          onClick={() => ui.deleteCopies(chosen)}
        >
          {local
            ? t("确认删除 {n} 个文件", { n: files.length })
            : t("确认删除卡内 {n} 个文件", { n: files.length })}
        </button>
      </div>
    </Modal>
  );
}
function VideoLocations({ run, ui }: { run: Run; ui: Workspace }) {
  const written = run.outcome.written.filter(isVideo);
  const existing = run.outcome.existing.filter(isVideo);
  if (!written.length && !existing.length) return null;
  const videoGroups = [
    [written, "写入"],
    [existing, "已存在"],
  ] as const;
  return (
    <details className="mb-4 text-xs">
      <summary className="cursor-pointer">
        {t("视频 · 写入 {written} 个 · 已存在 {existing} 个", {
          written: written.length,
          existing: existing.length,
        })}
      </summary>
      <ul className="mt-2 max-h-44 space-y-3 overflow-auto">
        {videoGroups.flatMap(([paths, status]) =>
          paths.map((path) => (
            <li
              key={`${status}:${path}`}
              className="flex items-start justify-between gap-3"
            >
              <div className="min-w-0">
                <p className="break-all font-medium">
                  {baseName(path)}{" "}
                  <span className="muted font-normal">{t(status)}</span>
                </p>
                <p className="muted mt-1 break-all font-mono">
                  {displayPath(path)}
                </p>
              </div>
              <button
                className="shrink-0 underline"
                onClick={() => ui.openSourceFolder(path)}
              >
                {t("打开视频目录")}
                <span className="sr-only"> {baseName(path)}</span>
              </button>
            </li>
          )),
        )}
      </ul>
    </details>
  );
}
export function Modals({ ui }: { ui: Workspace }) {
  const { modal, closeModal } = ui;
  if (modal === "last" || modal === "copies") return <DeleteCopies ui={ui} />;
  if (modal === "settings")
    return (
      <SettingsModal
          settingsPage={ui.settingsPage}
          hdrPrefs={ui.hdrPrefs}
        settings={ui.relink ?? ui.settings}
        error={translateError(ui.notice)}
        onClose={closeModal}
        onSave={ui.savePreset}
        relinking={!!ui.relink}
      />
    );
  if (modal === "dry")
    return (
      <Modal title={t("详细清单")} onClose={closeModal} wide>
        <div className="mb-5 flex items-center justify-between text-xs text-[var(--muted)]">
          <span>{t("{n} 个日期", { n: ui.dates.length })}</span>
          <span>{t("{n} 个文件", { n: ui.included.length })}</span>
        </div>
        <Plan items={ui.included} />
        <div className="mt-5 flex justify-end">
          <button className={secondary} onClick={closeModal}>
            {t("关闭")}
          </button>
        </div>
      </Modal>
    );
  if (modal === "confirm") {
    const cleaning = ui.cards.filter(
      (card) => ui.clean.includes(card.id) && ui.selected.includes(card.id),
    );
    const copies = sourceCopies(ui.included, ui.clean, ui.cleanExisting);
    const files = copies.filter((file) => !file.readonly);
    const counts = new Map<string, number>();
    for (const file of files)
      counts.set(file.card, (counts.get(file.card) ?? 0) + 1);
    const hasOld = ui.included.some(
      (item) =>
        item.action === "exists" &&
        item.sources.some((file) => ui.clean.includes(file.card)),
    );
    const oldLabel = t("一并清理之前已导过的重复文件");
    return (
      <Modal title={t("确认导入")} onClose={closeModal}>
        <div className="mb-6">
          <p className="mb-2 text-[10px] tracking-widest text-[var(--muted)]">
            {t("目标位置")}
          </p>
          <p className="break-all font-mono text-sm leading-relaxed">
            {displayPath(ui.profile.root)}
          </p>
        </div>
        {cleaning.length > 0 && (
          <div className="space-y-5 border-t border-[var(--line)] pt-5">
            <div className="space-y-3">
              {cleaning.map((card) => (
                <div
                  key={card.id}
                  className="flex items-center justify-between gap-4 text-xs"
                >
                  <span className="min-w-0 break-all">{sourceName(card)}</span>
                  <span className="shrink-0 text-right tabular-nums text-[var(--warn)]">
                    {t("将删除 {n} 个文件", { n: counts.get(card.id) ?? 0 })}
                  </span>
                </div>
              ))}
            </div>
            {hasOld && (
              <div className="flex items-center gap-3 text-xs">
                <CheckBox
                  checked={ui.cleanExisting}
                  onChange={ui.setCleanExisting}
                  label={oldLabel}
                  disabled={ui.running}
                />
                <span>{oldLabel}</span>
              </div>
            )}
            <DeleteFiles files={files} ui={ui} />
            {copies.some((file) => file.readonly) && (
              <p className="text-xs text-[var(--muted)]">
                {t("受保护文件将保留。")}
              </p>
            )}
            {!ui.restrictedImport && ui.profile?.clear_index && (
              <p className="text-xs leading-relaxed text-[var(--warn)]">
                {t("整卡清空后，将备份并校验 AVF_INFO，再清理索引。")}
              </p>
            )}
          </div>
        )}
        <div className="mt-7 flex flex-wrap justify-end gap-3 border-t border-[var(--line)] pt-5">
          <button
            className={secondary}
            disabled={ui.running}
            onClick={closeModal}
          >
            {t("返回")}
          </button>
          <button
            className={primary}
            disabled={ui.running || !ui.included.length}
            onClick={ui.startConfirmed}
          >
            {files.length ? t("确认导入并清理") : t("确认导入")}
          </button>
        </div>
      </Modal>
    );
  }
  if (modal === "history") return <ImportHistory ui={ui} />;
  if (modal === "result" && ui.result) {
    const run = ui.result;
    const runWarning = run.error || run.outcome.warnings[0];
    const warning = runWarning
      ? translateError(runWarning)
      : run.status !== "completed"
        ? statusLabel(run.status)
        : "";
    return (
      <Modal title={t("导入结果")} onClose={closeModal} wide>
        <div className="mb-6 flex items-center gap-3">
          <div className="rounded-full bg-[var(--hover)] p-3">
            {run.status === "completed" ? (
              <Check size={20} />
            ) : (
              <AlertTriangle size={20} />
            )}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-medium">{statusLabel(run.status)}</h3>
            <p
              className="mt-1 truncate font-mono text-[11px] text-[var(--muted)]"
              title={displayPath(run.root)}
            >
              {displayPath(run.root)}
            </p>
          </div>
          <time className="ml-auto shrink-0 text-[10px] text-[var(--muted)]">
            {stamp(run.at).label}
          </time>
        </div>
        <div
          className={`mb-5 grid gap-3 ${run.outcome.protected.length ? "grid-cols-4" : "grid-cols-3"}`}
        >
          {(["written", "existing", "deleted", "protected"] as const)
            .filter(
              (key) => key !== "protected" || run.outcome.protected.length > 0,
            )
            .map((key) => (
              <div
                key={key}
                className="rounded-xl border border-[var(--line)] bg-[var(--canvas)] px-4 py-5"
              >
                <div className="text-2xl font-light tabular-nums">
                  {run.outcome[key].length}
                </div>
                <div className="mt-2 text-[10px] text-[var(--muted)]">
                  {reportLabel(key)}
                </div>
              </div>
            ))}
        </div>
        {run.outcome.protected.length > 0 && (
          <p className="muted mb-3">
            {t("已跳过 {n} 个受保护文件。", {
              n: run.outcome.protected.length,
            })}
            {ui.plan && ui.plan.token === run.next?.token && (
              <button className="ml-2 underline" onClick={ui.manageRetained}>
                {t("管理受保护文件")}
              </button>
            )}
          </p>
        )}
        <VideoLocations run={run} ui={ui} />
        <details className="mb-4 text-xs">
          <summary className="cursor-pointer text-[var(--muted)]">
            {t("查看明细")}
          </summary>
          <div className="mt-2">
            <Report run={run} />
          </div>
        </details>
        {warning && (
          <p
            role="status"
            title={warning}
            className="mb-5 flex items-center gap-2 text-xs text-[var(--warn)]"
          >
            <AlertTriangle size={13} className="shrink-0" />
            <span className="truncate">{warning}</span>
          </p>
        )}
        {ui.notice && (
          <p role="alert" className="mt-4 text-xs text-[var(--warn)]">
            {translateError(ui.notice)}
          </p>
        )}
        <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--line)] pt-5">
          {ui.canDeleteLast && (
            <button
              className={secondary}
              disabled={ui.ejecting}
              onClick={ui.deleteLast}
            >
              {copyLabel(cardsWithCopies(ui.cards, ui.lastItems), true)}
            </button>
          )}
          {run.outcome.written.some(isViewable) ? (
            <button className={secondary} onClick={ui.openRecent}>
              {t("查看本次导入")}
            </button>
          ) : (
            <button
              className={secondary}
              onClick={() => {
                closeModal();
                ui.setTab("library");
              }}
            >
              {t("查看图库")}
            </button>
          )}
          <button className={secondary} onClick={ui.openFolder}>
            <FolderOpen size={14} />
            {t("打开文件夹")}
          </button>
          {ui.resultCards
            .filter((card) => !card.id.startsWith("local:"))
            .map((card) => (
              <button
                key={card.id}
                title={t("安全弹出可能同时弹出同一设备的另一卷")}
                className={secondary}
                disabled={ui.ejecting}
                onClick={() => ui.eject(card.id)}
              >
                <LogOut size={14} />
                {t("弹出 {name}", { name: cardName(card) })}
              </button>
            ))}
          <button className={primary} onClick={closeModal}>
            {t("完成")}
          </button>
        </div>
      </Modal>
    );
  }
  return null;
}
