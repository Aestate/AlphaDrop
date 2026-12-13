import { t } from "./i18n";
import { cardName, type Card, type Item, type Media } from "./types";

export const isLocalSource = (card: Card) => card.id.startsWith("local:");

export const displayPath = (path: string) =>
  path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");

export const sourceName = (card: Card) =>
  isLocalSource(card)
    ? t("本地目录 · {path}", { path: displayPath(card.root) })
    : cardName(card);

export function copyLabel(cards: Card[], last: boolean) {
  const local = cards.some(isLocalSource);
  if (last) return t("清理上次已导文件");
  return local ? t("清理已导文件") : t("清理卡内已导文件");
}

export function cardsWithCopies(cards: Card[], items: Item[]) {
  const sources = new Set(
    items.flatMap((item) => item.sources.map((file) => file.card)),
  );
  return cards.filter((card) => sources.has(card.id));
}

export function sourceCopies(
  items: Item[],
  ids: string[],
  includeExisting = true,
) {
  const cards = new Set(ids);
  const copies = new Map<string, Media>();
  for (const item of items) {
    if (item.action === "exists" && !includeExisting) continue;
    for (const source of item.sources)
      if (cards.has(source.card)) copies.set(source.path, source);
  }
  return [...copies.values()];
}
