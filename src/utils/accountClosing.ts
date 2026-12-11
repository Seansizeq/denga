/**
 * Закритий рахунок — той, яким більше не користуються.
 *
 * Він лишається в базі разом із усіма своїми операціями (інакше вони осиротіли
 * б: місячні витрати рахували б покупки, яких не зробив жоден рахунок), але
 * зникає з гаманця, з капіталу й з усіх списків, де рахунок вибирають.
 *
 * `/api/accounts` віддає закриті рахунки нарівні з рештою — саме тому, що
 * їхні назви ще потрібні історії. Фільтрує кожен екран сам, цією функцією, щоб
 * «відкритий» скрізь означало те саме.
 */
export const isAccountClosed = (row: unknown): boolean => {
  if (!row || typeof row !== 'object') return false;
  const value = (row as { closedAt?: unknown }).closedAt;
  return typeof value === 'string' && value.trim() !== '';
};

/** Лише ті рахунки, які ще приймають нові операції. */
export const openAccountsOnly = <T,>(rows: readonly T[]): T[] => rows.filter((row) => !isAccountClosed(row));
