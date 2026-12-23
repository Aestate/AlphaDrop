import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { t } from "../i18n";

export type HdrMode = "hdr" | "sdr";

export function useHdrDisplay(hdr: boolean, originalReady: boolean, failed = false) {
  const [highRange, setHighRange] = useState(
    () => window.matchMedia("(dynamic-range: high)").matches,
  );
  const [mode, setMode] = useState<HdrMode>("hdr");
  const supportsLimit =
    typeof CSS !== "undefined" &&
    CSS.supports("dynamic-range-limit", "no-limit") &&
    CSS.supports("dynamic-range-limit", "standard");
  useEffect(() => {
    const media = window.matchMedia("(dynamic-range: high)");
    const change = () => setHighRange(media.matches);
    change();
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const canCompare = hdr && originalReady && highRange && supportsLimit && !failed;
  const showHdr = hdr && originalReady && highRange && mode === "hdr" && !failed;
  const status = !hdr
    ? ""
    : failed
      ? t("Ultra HDR · 原片读取失败，回退 SDR 预览")
      : !originalReady
        ? t("Ultra HDR · 正在读取原片")
        : !highRange || mode === "sdr"
          ? t("Ultra HDR · 当前显示 SDR 基础图")
          : !supportsLimit
            ? t("Ultra HDR · 当前环境不支持 HDR/SDR 对照")
            : t("Ultra HDR · HDR 模式（取决于屏幕与系统）");
  const style = hdr
    ? ({ dynamicRangeLimit: showHdr ? "no-limit" : "standard" } as CSSProperties)
    : undefined;
  return { hdr, mode, highRange, canCompare, status, style, setMode, originalReady, failed };
}

export function HdrDisplayControls({ display }: {
  display: ReturnType<typeof useHdrDisplay>;
}) {
  if (!display.hdr) return null;
  return (
    <div className="hdr-display">
      <span className="hdr-display-status" role="status">{display.status}</span>
      <div className="hdr-display-buttons" role="group" aria-label={t("HDR/SDR 显示对照")}>
        <button
          type="button"
          aria-label={t("HDR 显示")}
          aria-pressed={display.canCompare && display.mode === "hdr"}
          disabled={!display.canCompare}
          onClick={() => display.setMode("hdr")}
        >
          HDR
        </button>
        <button
          type="button"
          aria-label={t("SDR 显示")}
          aria-pressed={!display.highRange || display.mode === "sdr"}
          disabled={!display.canCompare}
          onClick={() => display.setMode("sdr")}
        >
          SDR
        </button>
      </div>
    </div>
  );
}
