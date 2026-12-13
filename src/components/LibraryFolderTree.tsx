import { useId, useState } from "react";
import { ChevronRight, Folder } from "lucide-react";
import { t } from "../i18n";
import type { FolderRow, FolderSummary } from "./LibraryFolders";

export function LibraryFolderTree({
  rows,
  latestYear,
  selected,
  choose,
}: {
  rows: FolderRow[];
  latestYear?: string;
  selected: string | null;
  choose: (path: string) => void;
}) {
  const id = useId();
  const [openYears, setOpenYears] = useState<Record<string, boolean>>({});
  const folderButton = ({ path, count }: FolderSummary) => {
    const name = path || t("根目录");
    return (
      <li key={path}>
        <button
          type="button"
          className={`library-folder-row date-option flex w-full items-center gap-2 text-left ${selected === path ? "selected" : ""}`}
          data-folder={path}
          aria-pressed={selected === path}
          title={name}
          onClick={() => choose(path)}
        >
          <Folder size={14} className="muted shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <span className="muted">{count}</span>
        </button>
      </li>
    );
  };
  return (
    <ul className="library-folder-tree">
      {rows.map((row) => {
        if (row.kind === "folder") return folderButton(row);
        const { year, folders, count } = row;
        const open = openYears[year] ?? year === latestYear;
        const groupId = `${id}-${year}`;
        return (
          <li key={year}>
            <button
              type="button"
              className="library-year-row date-option flex w-full items-center gap-2 text-left"
              data-year={year}
              aria-expanded={open}
              aria-controls={open ? groupId : undefined}
              onClick={() =>
                setOpenYears((current) => ({ ...current, [year]: !open }))
              }
            >
              <ChevronRight
                size={14}
                className="muted shrink-0"
                aria-hidden="true"
              />
              <strong className="flex-1">{year}</strong>
              <span className="muted">{count}</span>
            </button>
            {open && (
              <ul id={groupId} className="library-year-folders">
                {folders.map(folderButton)}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
