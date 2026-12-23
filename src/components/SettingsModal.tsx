import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Folder, Plus, Settings, Trash2 } from "lucide-react";
import { t } from "../i18n";
import {
  call,
  size,
  errorText,
  type SettingsData,
  type HdrPrefs,
  type Profile,
} from "../types";
import { Toggle } from "./Controls";
import {
  ArchiveFormat,
  archiveFormatError,
  ArchivePreview,
} from "./ArchiveFormat";
import { LanguagePicker } from "./LanguagePicker";
import { ExternalEditors } from "./PhotoMenu";
import { Modal } from "./ui/dialog";
import "./Layout20.css";

const input =
  "w-full rounded-lg border border-[var(--line)] bg-[var(--canvas)] px-3 py-2.5 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]";
const secondary =
  "rounded-lg border border-[var(--line)] px-4 py-2 text-sm transition hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] disabled:opacity-40";
export function SettingsModal({
  relinking = false,
  settingsPage,
  hdrPrefs,
  settings,
  error,
  onClose,
  onSave,
}: {
  relinking?: boolean;
  settingsPage: "general" | "profiles";
  hdrPrefs: HdrPrefs;
  settings: SettingsData;
  error: string;
  onClose: () => void;
  onSave: (settings: SettingsData) => Promise<boolean>;
}) {
  const [page, setPage] = useState(relinking ? "profiles" : settingsPage);
  const [hdr, setHdr] = useState<HdrPrefs>(hdrPrefs);
  const [draft, setDraft] = useState<SettingsData>(() =>
    structuredClone(settings),
  );
  const [saving, setSaving] = useState(false),
    [localError, setLocalError] = useState("");
  const [cache, setCache] = useState<number>();
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    void call<number>("thumbnail_cache", { clear: false })
      .then(setCache)
      .catch(() => {});
  }, []);
  const p =
    draft.profiles.find((x) => x.id === draft.active) || draft.profiles[0];
  const change = (patch: Partial<Profile>) =>
    setDraft((d) => ({
      ...d,
      profiles: d.profiles.map((x) => (x.id === p.id ? { ...x, ...patch } : x)),
    }));
  const pick = async () => {
    try {
      const root = await open({
        directory: true,
        multiple: false,
        title: t("选择归档目录"),
      });
      if (typeof root === "string") change({ root });
    } catch (e) {
      setLocalError(errorText(e));
    }
  };
  const valid =
    draft.profiles.length > 0 &&
    draft.profiles.every(
      (x) => x.name.trim() && x.root.trim() && !archiveFormatError(x.template),
    );
  const invalidOtherFormat = draft.profiles.some(
    (x) => x.id !== p?.id && archiveFormatError(x.template),
  );
  return (
    <Modal
      headerActions={!relinking ? <LanguagePicker /> : undefined}
      title={relinking ? t("重新关联历史目录") : t("设置")}
      onClose={() => {
        if (!saving) onClose();
      }}
      wide
    >
      <div className="settings-workspace">
        <div className="settings-layout">
          <aside className="settings-navigation">
            {!relinking && (
              <nav aria-label={t("设置")} className="settings-nav-links">
                {([
                  ["general", "通用", Settings],
                  ["profiles", "归档预设", Folder],
                ] as const).map(([value, label, Icon]) => (
                  <button
                    type="button"
                    key={value}
                    disabled={saving}
                    aria-pressed={page === value}
                    onClick={() => setPage(value)}
                    className="settings-nav-link"
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span>{t(label)}</span>
                  </button>
                ))}
              </nav>
            )}
            {page === "profiles" && (
              <div className="settings-profile-links" role="group" aria-label={t("归档预设")}>
                {draft.profiles.map((x) => (
                  <button
                    disabled={saving}
                    key={x.id}
                    onClick={() => setDraft({ ...draft, active: x.id })}
                    aria-pressed={p?.id === x.id}
                    className="settings-profile-link"
                    title={x.name || t("未命名")}
                  >
                    <Folder size={15} className="shrink-0" />
                    <span className="truncate">{x.name || t("未命名")}</span>
                  </button>
                ))}
                <button
                  disabled={saving}
                  onClick={() => {
                    const id = crypto.randomUUID();
                    setDraft({
                      ...draft,
                      active: id,
                      profiles: [
                        ...draft.profiles,
                        {
                          id,
                          name: t("新预设"),
                          root: "",
                          template: "{YYYY}/{YYYY}-{MM}-{DD}",
                          split: false,
                          xml: false,
                          proxy: false,
                          mtime: true,
                          clear_index: false,
                        },
                      ],
                    });
                  }}
                  className="settings-profile-link settings-profile-add"
                >
                  <Plus size={15} />
                  {t("新建预设")}
                </button>
              </div>
            )}
          </aside>
          <div key={page} className="settings-content">
            <h2 className="settings-page-title">{t(page === "profiles" ? "归档预设" : "通用")}</h2>
            {relinking && (
              <p className="mb-4 text-xs muted">
                {t("保存后将添加原目录预设，当前导入位置保持不变。")}
              </p>
            )}
            {page === "profiles" ? (
              <fieldset disabled={saving} className="min-w-0 space-y-4 border-0 p-0">
                {p && (
                  <>
                    <label className="block space-y-2 text-xs text-[var(--muted)]">
                      <span>{t("预设名称")}</span>
                      <input
                        className={input}
                        value={p.name}
                        onChange={(e) => change({ name: e.target.value })}
                      />
                    </label>
                    <div className="space-y-2">
                      <label
                        htmlFor="archive-root"
                        className="text-xs text-[var(--muted)]"
                      >
                        {t("目标根目录")}
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="archive-root"
                          className={input}
                          value={p.root}
                          onChange={(e) => change({ root: e.target.value })}
                        />
                        <button className={secondary + " shrink-0"} onClick={pick}>
                          {t("浏览")}
                        </button>
                      </div>
                    </div>
                    <ArchiveFormat
                      key={p.id}
                      savedTemplate={
                        settings.profiles.find((x) => x.id === p.id)?.template ??
                        p.template
                      }
                      template={p.template}
                      split={p.split}
                      onChange={change}
                      disabled={saving}
                    />
                    <ArchivePreview
                      root={p.root}
                      template={p.template}
                      split={p.split}
                      compact
                    />
                    <div className="space-y-4 border-t border-[var(--line)] pt-5">
                      {(
                        [
                          ["xml", "同时导入视频 XML"],
                          ["proxy", "同时导入代理视频"],
                          ["mtime", "文件修改时间使用拍摄时间"],
                          ["clear_index", "整卡清理后归档并清理 AVF_INFO 索引"],
                        ] as const
                      ).map(([key, label]) => (
                        <div
                          key={key}
                          className="flex items-center justify-between gap-4 text-xs"
                        >
                          <span>{t(label)}</span>
                          <Toggle
                            disabled={saving}
                            label={t(label)}
                            checked={!!p[key]}
                            onChange={(v) => change({ [key]: v })}
                          />
                        </div>
                      ))}
                    </div>
                    {p.clear_index && (
                      <p className="text-xs leading-relaxed text-[var(--warn)]">
                        {t("清空媒体后，先备份并校验索引，再删除卡内索引。")}
                      </p>
                    )}
                    {draft.profiles.length > 1 && (
                      <button
                        className="flex items-center gap-2 text-xs text-[var(--muted)] hover:text-[var(--warn)]"
                        onClick={() => {
                          const profiles = draft.profiles.filter(
                            (x) => x.id !== p.id,
                          );
                          setDraft({ ...draft, profiles, active: profiles[0].id });
                        }}
                      >
                        <Trash2 size={13} />
                        {t("删除此预设")}
                      </button>
                    )}
                  </>
                )}
              </fieldset>
            ) : (
            <fieldset disabled={saving} className="min-w-0 space-y-4 border-0 p-0">
                <div className="space-y-4">
                  <p className="text-xs font-semibold">Ultra HDR</p>
                  <div className="flex items-center justify-between gap-4 text-sm">
                    <span>{t("导入后自动生成 Ultra HDR")}</span>
                    <Toggle label={t("导入后自动生成 Ultra HDR")} disabled={saving}
                      checked={hdr.auto} onChange={(auto) => setHdr({ ...hdr, auto })} />
                  </div>
                  <div className="space-y-3 text-xs">
                    {([
                      ["location", "Ultra HDR 输出位置", [["subfolder", "UHDR 子目录"], ["beside", "原 JPG 同级（_HDR.JPG）"]]],
                      ["performance", "生成速度", [["eco", "节能"], ["balanced", "均衡"], ["full", "全速"]]],
                      ["strength", "亮部强度", [["soft", "柔和"], ["normal", "标准"], ["strong", "增强"]]],
                    ] as const).map(([key, label, options]) => (
                      <div className="flex flex-wrap items-center justify-between gap-2" key={key}>
                        <span className="muted">{t(label)}</span>
                        <div role="group" aria-label={t(label)} className="settings-segments flex flex-wrap gap-1 rounded-lg border border-[var(--line)] bg-[var(--canvas)] p-1">
                          {options.map(([value, name]) => (
                            <button type="button" key={value} aria-pressed={hdr[key] === value}
                              className={`rounded-md px-3 py-1.5 ${hdr[key] === value ? "bg-[var(--hover)]" : "muted"}`}
                              onClick={() => setHdr({ ...hdr, [key]: value })}>{t(name)}</button>
                          ))}
                        </div>
                      </div>
                    ))}
                    <p className="muted">{t("基础图保留原 JPG 的 EXIF 和定位信息。")}</p>
                  </div>
                </div>
                <ExternalEditors />
                <div className="border-t border-[var(--line)] pt-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <p id="theme-label" className="text-xs text-[var(--muted)]">
                      {t("外观")}
                    </p>
                  </div>
                  <div
                    role="group"
                    aria-labelledby="theme-label"
                    className="inline-flex flex-wrap gap-1 rounded-lg border border-[var(--line)] bg-[var(--canvas)] p-1"
                  >
                    {(
                      [
                        ["system", "跟随系统"],
                        ["dark", "深色"],
                        ["light", "浅色"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        aria-pressed={draft.theme === value}
                        onClick={() => setDraft({ ...draft, theme: value })}
                        className={`rounded-md px-3 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] ${draft.theme === value ? "bg-[var(--hover)] text-[var(--text)]" : "text-[var(--muted)]"}`}
                      >
                        {t(label)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between border-t border-[var(--line)] pt-4 text-xs">
                  <span>
                    {t("缩略图缓存")}{" "}
                    <span className="muted ml-2">
                      {cache === undefined ? "—" : size(cache)} / 256 MB
                    </span>
                  </span>
                  <button
                    className="button subtle"
                    disabled={!cache || clearing}
                    onClick={async () => {
                      setClearing(true);
                      try {
                        setCache(
                          await call<number>("thumbnail_cache", { clear: true }),
                        );
                      } catch (e) {
                        setLocalError(errorText(e));
                      } finally {
                        setClearing(false);
                      }
                    }}
                  >
                    {t("清空缓存")}
                  </button>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span>{t("从来源删除的照片")}</span>
                  <button
                    className="button subtle"
                    type="button"
                    onClick={() => {
                      setLocalError("");
                      void call("open_recovery").catch((e) =>
                        setLocalError(errorText(e)),
                      );
                    }}
                  >
                    {t("打开恢复文件夹")}
                  </button>
                </div>
              </fieldset>
            )}
          </div>
        </div>
        <div className="settings-alerts" hidden={!invalidOtherFormat && !localError && !error}>
          {invalidOtherFormat && (
            <p role="alert" className="text-xs text-[var(--warn)]">
              {t("请为其他预设重新选择归档格式。")}
            </p>
          )}
          {(localError || error) && (
            <p role="alert" className="text-xs text-[var(--warn)]">
              {localError || error}
            </p>
          )}
        </div>
        <div className="settings-footer">
          <button className={secondary} disabled={saving} onClick={onClose}>
            {t("取消")}
          </button>
          <button
            disabled={saving || !valid}
            className="rounded-lg bg-[var(--primary)] px-5 py-2 text-sm font-medium text-[var(--primary-fg)] hover:brightness-110 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
            onClick={async () => {
              setSaving(true);
              try {
                if (await onSave({ ...draft, hdr })) onClose();
              } catch (e) {
                setLocalError(errorText(e));
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? t("正在保存…") : t("保存设置")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
