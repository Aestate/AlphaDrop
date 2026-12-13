import type { Day, Item } from "./types";

export function groupItems(items: Item[]) {
  const days = new Map<string, Map<number, Item[]>>();
  const cardStats = new Map<string, { photos: number; videos: number }>();
  for (const item of items) {
    let groups = days.get(item.date);
    if (!groups) days.set(item.date, (groups = new Map()));
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
    for (const source of item.sources) {
      let counts = cardStats.get(source.card);
      if (!counts)
        cardStats.set(source.card, (counts = { photos: 0, videos: 0 }));
      if (["raw", "jpg", "heif"].includes(source.kind)) counts.photos++;
      if (source.kind === "video") counts.videos++;
    }
  }
  const groups: Day[] = Array.from(days, ([date, map]) => {
    const groups = Array.from(map, ([id, items]) => ({ id, items }));
    const items = groups.flatMap((g) => g.items);
    return {
      date,
      items,
      groups,
      bytes: items.reduce((n, i) => n + i.sources[0].size, 0),
    };
  }).sort((a, b) => b.date.localeCompare(a.date));
  return { groups, cardStats };
}

export function summarize(days: Day[]) {
  const included = days.flatMap((day) => day.items);
  const stats = { fresh: 0, bytes: 0, merged: 0, pairs: 0, existing: 0 };
  for (const item of included) {
    if (item.action === "exists") stats.existing++;
    else {
      stats.fresh++;
      stats.bytes += item.sources[0].size;
    }
    if (item.sources.length > 1) stats.merged++;
  }
  for (const day of days)
    for (const group of day.groups) {
      const sources = group.items.flatMap((item) => item.sources);
      const raw = sources.filter((s) => s.kind === "raw");
      if (
        sources.some(
          (s) =>
            (s.kind === "jpg" || s.kind === "heif") &&
            raw.some((r) => r.card !== s.card),
        )
      )
        stats.pairs++;
    }
  return { included, stats };
}
