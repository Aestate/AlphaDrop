import { useCallback, useState } from "react";
import { ArrowDownUp } from "lucide-react";
import { OptionsMenu } from "./LibraryControls";
import { t } from "../i18n";

export type SortOrder = "desc" | "asc" | "count" | "size";

function readSort(key: string): SortOrder {
  try {
    const value = localStorage.getItem(key);
    if (value === "asc" || value === "count" || value === "size") return value;
  } catch {
    // Sorting remains available if the WebView cannot access local storage.
  }
  return "desc";
}

export function useSort(key: string) {
  const storageKey = `alphadrop.sort.${key}`;
  const [choice, setChoice] = useState(() => ({
    key: storageKey,
    value: readSort(storageKey),
  }));
  const sort = choice.key === storageKey ? choice.value : readSort(storageKey);
  const setSort = useCallback(
    (value: SortOrder) => {
      setChoice({ key: storageKey, value });
      try {
        localStorage.setItem(storageKey, value);
      } catch {
        // Keep the choice in state for this session.
      }
    },
    [storageKey],
  );
  return [sort, setSort] as const;
}

export function SortMenu({
  label,
  kind,
  value,
  choose,
}: {
  label: string;
  kind: "folder" | "date" | "batch";
  value: SortOrder;
  choose: (value: SortOrder) => void;
}) {
  const [desc, asc] = {
    folder: ["名称降序", "名称升序"],
    date: ["日期降序", "日期升序"],
    batch: ["时间降序", "时间升序"],
  }[kind];
  const options: { value: SortOrder; label: string }[] = [
    { value: "desc", label: t(desc) },
    { value: "asc", label: t(asc) },
    { value: "count", label: t("文件数最多") },
  ];
  if (kind !== "batch") options.push({ value: "size", label: t("容量最大") });
  return (
    <OptionsMenu
      label={label}
      value={kind === "batch" && value === "size" ? "desc" : value}
      options={options}
      choose={choose}
      icon={<ArrowDownUp size={14} aria-hidden="true" />}
    />
  );
}
