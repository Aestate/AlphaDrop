import { t, translateError } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
export type Card = {
  id: string;
  root: string;
  label: string;
  total: number;
  free: number;
};
export type Profile = {
  id: string;
  name: string;
  root: string;
  template: string;
  split: boolean;
  xml: boolean;
  proxy: boolean;
  mtime: boolean;
  clear_index: boolean;
};
export type Media = {
  card: string;
  path: string;
  name: string;
  kind: string;
  size: number;
  time: string;
  time_source: string;
  readonly: boolean;
};
export type Item = {
  sources: Media[];
  target: string;
  group: number;
  date: string;
  action: "new" | "exists";
  conflict: boolean;
};
export type Progress = {
  phase: string;
  path: string;
  done: number;
  total: number;
  file_done: number;
  file_total: number;
  speed: number;
};
export type Run = {
  next?: Plan;
  at: string;
  status: string;
  root: string;
  outcome: {
    written: string[];
    existing: string[];
    deleted: string[];
    protected: string[];
    warnings: string[];
  };
  error: string | null;
};
export type HdrPrefs = {
  auto: boolean;
  location: "subfolder" | "beside";
  strength: "soft" | "normal" | "strong";
  performance: "eco" | "balanced" | "full";
};
export type SettingsData = {
  hdr?: HdrPrefs;
  first_run?: boolean;
  profiles: Profile[];
  active: string;
  theme: string;
};
export type Plan = { token: string; items: Item[]; imageKey?: string };
export type Day = {
  date: string;
  items: Item[];
  groups: { id: number; items: Item[] }[];
  bytes: number;
};
export type ModalName =
  | ""
  | "settings"
  | "dry"
  | "history"
  | "confirm"
  | "result"
  | "last"
  | "copies"
  | "hdr-queue";
export const baseName = (path: string) =>
  path.split(/[\\/]/).filter(Boolean).at(-1) || path;
export const cardName = (card: Card) =>
  card.id.startsWith("local:")
    ? baseName(card.root)
    : card.root.replace(/[\\/]+$/, "") || card.label;
export const phases: Record<string, string> = {
  scan: "扫描中",
  copy: "复制中",
  verify: "校验中",
  clean: "清理中",
  done: "完成",
  "existing-source": "校验中",
  "existing-target": "校验中",
  "clean-target": "校验中",
  "clean-source": "校验中",
  "index-copy": "复制中",
  "index-verify": "校验中",
  "index-clean": "清理中",
};
export const fallback: SettingsData = {
  profiles: [
    {
      id: "default",
      name: "我的照片",
      root: "",
      template: "{YYYY}/{YYYY}-{MM}-{DD}",
      split: false,
      xml: false,
      proxy: false,
      mtime: true,
      clear_index: false,
    },
  ],
  active: "default",
  theme: "system",
};
export const desktop =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const call = <T>(name: string, args?: Record<string, unknown>) =>
  desktop
    ? invoke<T>(name, args)
    : Promise.reject(new Error(t("请在 AlphaDrop 桌面应用中使用此功能")));
export const size = (n: number) =>
  !n
    ? "0 B"
    : n >= 1073741824
      ? `${(n / 1073741824).toFixed(2)} GB`
      : n >= 1048576
        ? `${(n / 1048576).toFixed(1)} MB`
        : `${(n / 1024).toFixed(1)} KB`;
export const errorText = (e: unknown) =>
  translateError(e instanceof Error ? e.message : String(e));
export const unique = <T>(a: T[]) => Array.from(new Set(a));
export const statusLabel = (status: string) =>
  t(
    (
      {
        completed: "已完成",
        failed: "失败",
        cancelled: "已取消",
        running: "未记录完成（可能中断）",
      } as Record<string, string>
    )[status] || status,
  );
