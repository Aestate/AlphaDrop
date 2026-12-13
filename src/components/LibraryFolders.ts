export type FolderSummary = { path: string; count: number; bytes: number };
type FolderSort = "asc" | "desc" | "count" | "size";
type YearSummary = {
  year: string;
  folders: FolderSummary[];
  count: number;
  bytes: number;
};
export type FolderRow =
  ({ kind: "folder" } & FolderSummary) | ({ kind: "year" } & YearSummary);

function folderYear(path: string) {
  for (const name of path.split(/[\\/]/)) {
    const match =
      /^(\d{4})(?:\D|$)/.exec(name) ??
      /^(\d{4})(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])?$/.exec(name);
    if (match) return match[1];
  }
}

export function groupLibraryFolders(
  folders: readonly FolderSummary[],
  sort: FolderSort,
  compareNames: (a: string, b: string) => number,
) {
  const rows: FolderRow[] = [];
  const years = new Map<string, YearSummary>();
  const compare = (
    a: { count: number; bytes: number },
    b: { count: number; bytes: number },
    aName: string,
    bName: string,
  ) => {
    if (sort === "asc") return compareNames(aName, bName);
    const descending = compareNames(bName, aName);
    if (sort === "count") return b.count - a.count || descending;
    if (sort === "size") return b.bytes - a.bytes || descending;
    return descending;
  };

  for (const folder of folders) {
    const year = folderYear(folder.path);
    if (!year) {
      rows.push({ kind: "folder", ...folder });
      continue;
    }
    let summary = years.get(year);
    if (!summary) {
      summary = { year, folders: [], count: 0, bytes: 0 };
      years.set(year, summary);
    }
    summary.folders.push(folder);
    summary.count += folder.count;
    summary.bytes += folder.bytes;
  }

  for (const summary of years.values()) {
    summary.folders.sort((a, b) => compare(a, b, a.path, b.path));
    rows.push({ kind: "year", ...summary });
  }
  const rowName = (row: FolderRow) =>
    row.kind === "year" ? row.year : row.path;
  rows.sort((a, b) => compare(a, b, rowName(a), rowName(b)));
  return { rows, latestYear: [...years.keys()].sort().at(-1) };
}
