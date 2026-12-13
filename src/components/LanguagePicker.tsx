import { Languages } from "lucide-react";
import { useState } from "react";
import { t, setLanguage, useLanguage } from "../i18n";

export function LanguagePicker() {
  const value = useLanguage();
  const [failed, setFailed] = useState(false);
  return (
    <div
      className="language-picker"
      role="group"
      aria-label={t("语言")}
      title={t("语言")}
    >
      <Languages aria-hidden="true" size={15} />
      {(["system", "zh-CN", "en"] as const).map((option) => (
        <button
          type="button"
          key={option}
          data-language={option}
          lang={option === "system" ? undefined : option}
          aria-pressed={value === option}
          onClick={() => setFailed(!setLanguage(option))}
        >
          {option === "system"
            ? t("跟随系统")
            : option === "zh-CN"
              ? "简体中文"
              : "English"}
        </button>
      ))}
      {failed && <small role="alert">{t("语言偏好未能保存")}</small>}
    </div>
  );
}
