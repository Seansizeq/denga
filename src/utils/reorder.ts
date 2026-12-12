/**
 * Новий порядок після кроку на одну позицію вгору (`-1`) чи вниз (`1`).
 * `null` — крок за край: перший уже нагорі, останній уже внизу.
 */
export const moveItem = <T>(list: readonly T[], index: number, delta: -1 | 1): T[] | null => {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return null;
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
};
