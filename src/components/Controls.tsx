import { Check } from "lucide-react";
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
