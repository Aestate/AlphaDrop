import { video20 } from "./locales/video20";
import { useSyncExternalStore } from "react";
import { backend } from "./locales/backend";
import { common } from "./locales/common";
import { setup } from "./locales/setup";
import { imports } from "./locales/imports";
import { library16 } from "./locales/library16";
import { library } from "./locales/library";
import { hdr } from "./locales/hdr";
import { workspace18 } from "./locales/workspace18";
import { hdrDisplay } from "./locales/hdrDisplay";

export type Locale = "zh-CN" | "en";
export type Language = Locale | "system";
const dictionary: Record<string, string> = {
  ...backend,
  ...library,
  ...library16,
  ...imports,
  ...setup,
  ...common,
  ...hdr,
  ...hdrDisplay,
  ...workspace18,
  ...video20,
};
const key = "alphadrop.language";
const listeners = new Set<() => void>();
function preference(): Language {
  try {
    const saved = localStorage.getItem(key);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    /* Private profiles can disable local storage. */
  }
  return "system";
}
let choice = preference();
function resolve(mode: Language): Locale {
  if (mode !== "system") return mode;
  return /^zh(?:-|$)/i.test(navigator.language) ? "zh-CN" : "en";
}
let active = resolve(choice);
export const locale = () => active;
export const language = () => choice;
document.documentElement.lang = active;
function update(next: Language) {
  choice = next;
  active = resolve(next);
  document.documentElement.lang = active;
  listeners.forEach((notify) => notify());
}
export function setLanguage(next: Language) {
  update(next);
  try {
    localStorage.setItem(key, next);
    return true;
  } catch {
    return false;
  }
}
window.addEventListener("storage", (e) => {
  if (e.key === key || e.key === null) update(preference());
});
window.addEventListener("languagechange", () => {
  if (choice === "system") update(choice);
});
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export function useLanguage() {
  useSyncExternalStore(subscribe, () => choice + "/" + active);
  return choice;
}

export function t(message: string, values?: Record<string, string | number>) {
  const text =
    active === "en" && Object.hasOwn(dictionary, message)
      ? dictionary[message]
      : message;
  return !values
    ? text
    : text.replace(/\{(\w+)\}/g, (token, name: string) =>
        Object.hasOwn(values, name) ? String(values[name]) : token,
      );
}

// Match only entire known diagnostics. Never translate or rewrite a path embedded in one.
const diagnostics = Object.keys(backend).flatMap((message) => {
  const slot = /\{(\w+)\}/.exec(message);
  return slot
    ? [
        {
          message,
          before: message.slice(0, slot.index),
          after: message.slice(slot.index + slot[0].length),
          name: slot[1],
        },
      ]
    : [];
});
export function translateError(message: string): string {
  if (!message) return message;
  if (active === "zh-CN") {
    switch (message) {
      case "请选择需要删除副本的卡":
        return "请选择要清理的卡";
      case "只能补删上次保留的只读文件":
        return "只能清理上次因保护而保留的文件";
      case "文件只读属性未能更新":
        return "无法更改文件保护状态";
      case "目标独立回读校验失败，保留全部来源":
        return "导入校验失败，原文件已全部保留";
      case "请从当前图库选择待废照片":
        return "请选择要清理的废片";
      case "请在图库中确认待废片回收":
        return "请在图库中确认清理废片";
    }
    return message.replace(
      /^无法修改只读属性，请检查介质写保护或文件占用：/,
      "无法更改保护状态，请检查存储卡写保护或文件占用。",
    );
  }
  if (Object.hasOwn(dictionary, message)) return t(message);
  for (const { message: template, before, after, name } of diagnostics) {
    if (message.startsWith(before) && message.endsWith(after)) {
      const value = message.slice(before.length, message.length - after.length);
      return t(template, { [name]: value });
    }
  }
  const separator = message.indexOf(": ");
  if (separator > 0) {
    const detail = message.slice(separator + 2);
    if (Object.hasOwn(backend, detail))
      return message.slice(0, separator + 2) + t(detail);
  }
  return message;
}
