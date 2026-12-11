interface CategoryUse {
  categoryId: string;
  type: string;
  date: string;
}

interface Options {
  /** Скільки чіпів показати у формі. */
  limit?: number;
  /** Скільки останніх операцій цього типу брати до уваги. */
  window?: number;
}

/**
 * Категорії для чіпів у формі операції: ті, що людина бере найчастіше.
 *
 * Рахуються лише останні операції, щоб звички, які змінились, не тримались
 * нагорі роками. Рівні за частотою — у порядку з Налаштування → Категорії,
 * і ним же добираються місця, коли історії ще мало. Вибрана категорія завжди
 * серед чіпів, інакше форма не показала б, що вибрано.
 */
export const pickFrequentCategories = (
  transactions: readonly CategoryUse[],
  type: 'expense' | 'income',
  catalogIds: readonly string[],
  selectedId: string,
  { limit = 5, window = 200 }: Options = {},
): string[] => {
  const rank = new Map(catalogIds.map((id, index) => [id, index]));

  const recent = transactions
    .filter((tx) => tx.type === type && rank.has(tx.categoryId))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, window);

  const counts = new Map<string, number>();
  for (const tx of recent) counts.set(tx.categoryId, (counts.get(tx.categoryId) ?? 0) + 1);

  const picked = [...counts.keys()]
    .sort((a, b) => counts.get(b)! - counts.get(a)! || rank.get(a)! - rank.get(b)!)
    .slice(0, limit);

  for (const id of catalogIds) {
    if (picked.length >= limit) break;
    if (!picked.includes(id)) picked.push(id);
  }

  if (rank.has(selectedId) && !picked.includes(selectedId) && limit > 0) {
    picked[picked.length - 1] = selectedId;
  }

  return picked;
};
