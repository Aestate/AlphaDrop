import { t } from "../i18n";
import { Check, CheckSquare, MinusSquare, Square } from "lucide-react";
type Props = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
};
export function CheckBox({ checked, onChange, label, disabled }: Props) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`check-control ${checked ? "checked" : ""}`}
    >
      <Check size={11} strokeWidth={3} />
    </button>
  );
}
export function Toggle({ checked, onChange, label, disabled }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`toggle-control ${checked ? "checked" : ""}`}
    >
      <span />
    </button>
  );
}

export function GallerySelectAll({ count, total, disabled, select, clear }: {
  count: number; total: number; disabled: boolean; select: () => void; clear: () => void;
}) {
  const all = total > 0 && count === total;
  const label = t(all ? "清空勾选" : "全选当前项目");
  const Icon = all ? CheckSquare : count ? MinusSquare : Square;
  return (
    <button type="button" className="icon-btn compact gallery-select-all"
      aria-label={label} title={label} disabled={disabled || !total}
      onClick={all ? clear : select}>
      <Icon size={18} />
    </button>
  );
}
