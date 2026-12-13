import { displayPath } from "./sourceDetails";
import { t } from "./i18n";
import type { Run } from "./types";

export const rootKey = (path: string) =>
  displayPath(path).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
export const runKey = (run: Run) => run.at + "|" + rootKey(run.root);
export const isPicture = (path: string) =>
  /\.(arw|jpe?g|hif|heif)$/i.test(path);
export const isMovie = (path: string) =>
  /\.(mp4|mov|mts|m2ts|mxf|avi|mpg|mpeg|m4v)$/i.test(path);
export const isViewable = (path: string) => isPicture(path) || isMovie(path);
const pad = (n: number) => String(n).padStart(2, "0");
export function stamp(at: string) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return { day: at, time: "", label: at };
  const day = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join(
    "-",
  );
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map(pad)
    .join(":");
  return { day, time, label: day + " " + time };
}
export function describe(run: Run) {
  const { written, existing, deleted, protected: kept, warnings } = run.outcome;
  let photos = 0,
    videos = 0;
  for (const path of written) {
    if (isPicture(path)) photos++;
    if (isMovie(path)) videos++;
  }
  const other = written.length - photos - videos;
  const summary = [
    photos && t("照片 {n}", { n: photos }),
    videos && t("视频 {n}", { n: videos }),
    other && t(other === 1 ? "1 个其他文件" : "{n} 个其他文件", { n: other }),
    existing.length && t("跳过 {n}", { n: existing.length }),
    deleted.length && t("已清理 {n}", { n: deleted.length }),
    kept.length && t("已保护 {n}", { n: kept.length }),
    warnings.length && t("提示 {n}", { n: warnings.length }),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    run,
    key: runKey(run),
    ...stamp(run.at),
    count: photos + videos,
    summary,
  };
}
