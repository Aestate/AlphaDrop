import { useEffect, useState } from "react";
import { t } from "../i18n";
import { call, size } from "../types";

type Estimate = {
  count: number;
  sampled: number;
  points: [quality: number, bytes: number][];
};

// Interpolate locally so a pointer move never queues a decode or file read.
function totalBytes(points: Estimate["points"], quality: number) {
  for (let i = 0; i < points.length; i++) {
    const [q, bytes] = points[i];
    if (q < quality) continue;
    if (!i || q === quality) return bytes;
    const [prev, base] = points[i - 1];
    return Math.round(
      base * Math.pow(bytes / base, (quality - prev) / (q - prev)),
    );
  }
  return points[points.length - 1][1];
}

type Props = {
  token: string;
  groups: number[];
  longEdge: number;
  stripExif: boolean;
  quality: number;
};

export function ExportEstimate({
  token,
  groups,
  longEdge,
  stripExif,
  quality,
}: Props) {
  const [estimate, setEstimate] = useState<Estimate | null>();
  useEffect(() => {
    setEstimate(undefined);
    let active = true;
    const timer = window.setTimeout(() => {
      void call<Estimate | null>("estimate_jpg", {
        token,
        groups,
        longEdge,
        stripExif,
      })
        .catch(() => null)
        .then((result) => {
          if (active) setEstimate(result);
        });
    }, 100);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [token, groups, longEdge, stripExif]);

  const bytes = estimate ? totalBytes(estimate.points, quality) : undefined;
  return (
    <div
      className="library-export-option jpg-estimate"
      title={
        estimate
          ? t("按 {n} 张照片估算，实际大小可能不同", { n: estimate.sampled })
          : undefined
      }
    >
      <span>{t("预计大小")}</span>
      <output data-testid="export-estimate" data-bytes={bytes}>
        {estimate && bytes ? (
          <>
            {estimate.count > 1 && (
              <span>
                {t("{n} 张 · 平均 {size}/张", {
                  n: estimate.count,
                  size: size(bytes / estimate.count),
                })}
              </span>
            )}
            <strong>{t("约 {size}", { size: size(bytes) })}</strong>
          </>
        ) : estimate === null ? (
          t("暂无法估算")
        ) : (
          t("估算中…")
        )}
      </output>
    </div>
  );
}
