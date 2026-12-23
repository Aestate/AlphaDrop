// The rate is measured over the active operation only, never across imports.
export function remainingSeconds(done: number, total: number, elapsedMs: number, rate?: number | null) {
  if (total <= done) return 0;
  if (rate !== undefined) {
    if (!rate || !Number.isFinite(rate) || rate <= 0) return null;
    return Math.max(1, Math.ceil((total - done) * 60 / rate));
  }
  if (!done || elapsedMs < 500) return null;
  return Math.max(1, Math.ceil((total - done) * elapsedMs / done / 1000));
}
