import assert from "node:assert/strict";
import { test } from "node:test";
import { groupLibraryFolders } from "../src/components/LibraryFolders.ts";

const folders = [
  { path: "", count: 1, bytes: 200 },
  { path: "扫描件/Project", count: 8, bytes: 80 },
  { path: "相机\\2025\\12\\02", count: 4, bytes: 400 },
  { path: "2026", count: 1, bytes: 99 },
  { path: "2026-02-02", count: 2, bytes: 25 },
  { path: "2026-02-10", count: 2, bytes: 300 },
  { path: "20260131", count: 2, bytes: 100 },
  { path: "Archive/202612", count: 3, bytes: 10 },
  { path: "123456789/旧档案", count: 2, bytes: 20 },
];
const compare = new Intl.Collator("zh-CN", { numeric: true }).compare;

test("groups supported date paths by year and keeps root and custom folders", () => {
  const { rows, latestYear } = groupLibraryFolders(folders, "desc", compare);
  assert.equal(latestYear, "2026");
  const year = rows.find((row) => row.kind === "year" && row.year === "2026");
  assert.equal(year.count, 10);
  assert.equal(year.bytes, 534);
  assert.deepEqual(
    year.folders.map(({ path }) => path),
    ["Archive/202612", "20260131", "2026-02-10", "2026-02-02", "2026"],
  );
  assert.equal(rows.find((row) => row.year === "2025").count, 4);
  assert.deepEqual(
    new Set(
      rows.filter((row) => row.kind === "folder").map(({ path }) => path),
    ),
    new Set(["", "扫描件/Project", "123456789/旧档案"]),
  );
});

test("sorting respects aggregate counts and sizes, while latest is independent of sort", () => {
  assert.equal(
    groupLibraryFolders(folders, "count", compare).rows[0].year,
    "2026",
  );
  const smallerFolders = folders.slice(0, 5);
  const bySize = groupLibraryFolders(smallerFolders, "size", compare);
  assert.equal(bySize.rows[0].year, "2025");
  assert.equal(bySize.latestYear, "2026");
  const byName = groupLibraryFolders(folders, "asc", compare);
  assert.equal(byName.rows[0].path, "");
  assert.equal(
    byName.rows.find((row) => row.year === "2026").folders[0].path,
    "2026",
  );
  assert.deepEqual(groupLibraryFolders([], "desc", compare), {
    rows: [],
    latestYear: undefined,
  });
});
