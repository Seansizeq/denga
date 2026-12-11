/**
 * Свої групи рахунків на клієнті.
 *
 * Група — лише заголовок, під яким банківський чи готівковий рахунок стоїть у
 * гаманці й у виборі рахунку. Тип рахунку вона не міняє.
 */
export type AccountGroup = { id: string; name: string; color: string; sortIndex: number };

export const isMoneySection = (section: string): boolean => section === 'bank' || section === 'cash';

export const parseAccountGroups = (raw: unknown): AccountGroup[] => {
  if (!Array.isArray(raw)) return [];
  const out: AccountGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    if (!id || !name) continue;
    const sortIndex = Number(r.sortIndex);
    out.push({
      id,
      name,
      color: typeof r.color === 'string' ? r.color : '#8E8E93',
      sortIndex: Number.isFinite(sortIndex) ? sortIndex : 0,
    });
  }
  return out.sort((a, b) => a.sortIndex - b.sortIndex);
};

/**
 * Група, під якою рахунок показується. Невідома група (видалена, чи кеш ще
 * старий) — `null`: рахунок лишається у своєму Банку чи Готівці, а не зникає.
 */
export const resolveAccountGroup = (
  row: { section: string; groupId?: string | null },
  groups: ReadonlyMap<string, AccountGroup>,
): AccountGroup | null => {
  if (!row.groupId || !isMoneySection(row.section)) return null;
  return groups.get(row.groupId) ?? null;
};
