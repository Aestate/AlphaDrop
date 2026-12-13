import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { open } from "@tauri-apps/plugin-dialog";
import { call, desktop, errorText, unique, type Card } from "./types";

export function useSources(report: (s: string) => void, enabled: boolean) {
  const [cards, setCards] = useState<Card[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const manuallyAdded = useRef(new Map<string, Card>());
  const known = useRef(new Set<string>());
  const request = useRef<Promise<void> | null>(null);
  const refresh = useCallback(() => {
    if (!desktop) return Promise.resolve();
    if (request.current) return request.current;
    request.current = call<Card[]>("volumes")
      .then((volumes) => {
        const all = new Map(manuallyAdded.current);
        for (const c of volumes) all.set(c.id, c);
        const added = [...all.keys()].filter((id) => !known.current.has(id));
        known.current = new Set(all.keys());
        const nextCards = [...all.values()];
        setCards((prev) =>
          prev.length === nextCards.length &&
          prev.every((c, i) => {
            const next = nextCards[i];
            return (
              c.id === next.id &&
              c.root === next.root &&
              c.label === next.label &&
              c.total === next.total &&
              c.free === next.free
            );
          })
            ? prev
            : nextCards,
        );
        setSelected((prev) => {
          const next = unique([...prev.filter((id) => all.has(id)), ...added]);
          return next.length === prev.length &&
            next.every((id, i) => id === prev[i])
            ? prev
            : next;
        });
      })
      .catch((e) => report(errorText(e)))
      .finally(() => {
        request.current = null;
      });
    return request.current;
  }, [report]);
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [refresh, enabled]);
  async function addLocal() {
    try {
      const root = await open({
        directory: true,
        multiple: false,
        title: t("选择本地目录"),
      });
      if (typeof root !== "string") return;
      const c = await call<Card>("local_card", { root });
      manuallyAdded.current.set(c.id, c);
      known.current.add(c.id);
      setCards((prev) => [...prev.filter((v) => v.id !== c.id), c]);
      setSelected((prev) => unique([...prev, c.id]));
    } catch (e) {
      report(errorText(e));
    }
  }
  return { cards, selected, setSelected, refresh, addLocal };
}
