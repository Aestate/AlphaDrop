import { useRef, useState } from "react";
import { t } from "../i18n";

const stops = [70, 80, 85, 92];
export function QualityControl({
  quality,
  change,
}: {
  quality: number;
  change: (value: number) => void;
}) {
  const dragging = useRef(false);
  const [draft, setDraft] = useState<string>();
  const label = t("JPG 质量");
  function commit() {
    if (draft !== undefined && draft.trim() && Number.isFinite(Number(draft))) {
      change(Math.min(100, Math.max(50, Math.round(Number(draft)))));
    }
    setDraft(undefined);
  }
  return (
    <div className="library-export-option">
      <span>{label}</span>
      <div className="jpg-quality">
        <div className="jpg-track">
          <input
            type="range"
            aria-label={label}
            aria-valuetext={quality + "%"}
            min={50}
            max={100}
            step={1}
            value={quality}
            onPointerDown={(e) => {
              dragging.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onLostPointerCapture={() => {
              dragging.current = false;
            }}
            onKeyDown={() => {
              dragging.current = false;
            }}
            onChange={(e) => {
              const value = e.currentTarget.valueAsNumber;
              const snap = dragging.current
                ? stops.find((n) => Math.abs(n - value) <= 1)
                : undefined;
              change(snap ?? value);
            }}
          />
          <div className="jpg-marks">
            {[50, ...stops, 100].map((n) => (
              <button
                key={n}
                type="button"
                tabIndex={-1}
                style={{ left: (n - 50) * 2 + "%" }}
                aria-label={label + " " + n + "%"}
                aria-pressed={n === quality}
                onClick={() => change(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
        <label className="jpg-number">
          <input
            type="number"
            inputMode="numeric"
            min={50}
            max={100}
            step={1}
            aria-label={label}
            value={draft ?? quality}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const n = e.currentTarget.valueAsNumber;
              setDraft(e.currentTarget.value);
              if (Number.isInteger(n) && n >= 50 && n <= 100) change(n);
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
          <span>%</span>
        </label>
      </div>
    </div>
  );
}
